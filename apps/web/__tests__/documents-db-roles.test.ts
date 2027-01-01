import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).sharedPoolModule(),
);
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => unknown) => fn(),
}));

// The rate is a network call: it must never run while a scope is open.
const { rateSeen } = vi.hoisted(() => ({
  rateSeen: [] as { inScope: boolean }[],
}));
vi.mock("@/lib/fx", async () => {
  const { currentTenant } = await import("@/lib/tenancy");
  return {
    getFxRateWithFallback: vi.fn(async () => {
      rateSeen.push({ inScope: currentTenant() !== undefined });
      return { rate: 1.1 };
    }),
  };
});

import { insertContact } from "./helpers/contact-tax";
import {
  completeSourceRecord,
  planBillFromRecord,
  refreshStoredRow,
  resumeSourceRecord,
} from "@/lib/inbox";
import { eq } from "drizzle-orm";
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
} from "@opentab/db/test-utils";
import {
  countryIntegrationSubmissions,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import { closeFlag } from "@/lib/inbox/close-flag";
import { createFlag } from "@/lib/inbox/create-flag";
import { hasRealRate } from "@/lib/inbox/draft-expense";
import { orgCurrencyOf } from "@/lib/books";
import {
  hasIgnoredSibling,
  ignoreStillUnmatched,
} from "@/lib/inbox/ignore-row";
import { identityOfRow } from "@/lib/inbox/identity";
import { findSubmittedInvoice } from "@/lib/inbox/match";
import { openFlagId } from "@/lib/inbox/open-flag";
import { reconcileDocument } from "@/lib/inbox/reconcile";
import { raiseSourceReview } from "@/lib/inbox/source-review";
import { lockBill } from "@/lib/inbox/link";
import { matchSupplier } from "@/lib/expenses/supplier-matching";
import { setSharedDb } from "./helpers/shared-db-mock";
import {
  seedCreditNote,
  seedInvoice,
  seedOrg,
  storedRow,
} from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

// Every helper below takes the db a scope gave it and runs as opentab_app on
// the data of two organisations.
let raw: TestDatabase;
let db: Db;
let teardown: () => Promise<void>;
let a: string;
let b: string;

const inA = <T>(fn: (tx: Db) => Promise<T>) =>
  inOrg({ orgId: a }, fn, { base: db });

beforeAll(async () => {
  const test = await createTestDb();
  raw = test.db;
  db = test.db as unknown as Db;
  teardown = test.teardown;
  setSharedDb(db);
  a = await seedOrg(raw, "roles-a");
  b = await seedOrg(raw, "roles-b");
});
afterAll(() => teardown());
beforeEach(async () => {
  rateSeen.length = 0;
  await asRole(raw, "opentab_app");
});
afterEach(() => resetRole(raw));

async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(raw);
  try {
    return await fn();
  } finally {
    await asRole(raw, "opentab_app");
  }
}

describe("document helpers take the db of the scope", () => {
  it("reconciles against the bills of its own organisation only", async () => {
    const [mine, theirs, row] = await asOwner(async () => [
      await seedBill(raw, a),
      await seedBill(raw, b),
      await storedRow(raw, a),
    ]);
    const decision = await inA((tx) =>
      reconcileDocument(tx, a, identityOfRow(row)),
    );
    const ids = JSON.stringify(decision);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
  });

  it("closes and reads flags only of its own organisation", async () => {
    const [flagA, flagB] = await asOwner(async () => {
      const rowA = await storedRow(raw, a);
      const rowB = await storedRow(raw, b);
      const mk = async (orgId: string, rowId: string) =>
        (
          await raw
            .insert(documentFlags)
            .values({
              orgId,
              kind: DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
              inboxItemId: rowId,
            })
            .returning()
        )[0];
      return [await mk(a, rowA.id), await mk(b, rowB.id)];
    });
    expect(await inA((tx) => closeFlag(tx, a, flagB.id, "resolved"))).toBe(
      false,
    );
    expect(
      await inA((tx) => openFlagId(tx, a, flagA.inboxItemId!, flagA.kind)),
    ).toBe(flagA.id);
    expect(await inA((tx) => closeFlag(tx, a, flagA.id, "resolved"))).toBe(
      true,
    );
    const [after] = await asOwner(() =>
      raw.select().from(documentFlags).where(eq(documentFlags.id, flagB.id)),
    );
    expect(after.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("ignores and raises cards only on its own rows", async () => {
    const [rowA, rowB] = await asOwner(async () => [
      await storedRow(raw, a, { sourceUid: "UID-ROLE" }),
      await storedRow(raw, b, { sourceUid: "UID-ROLE" }),
    ]);
    await inA((tx) => ignoreStillUnmatched(tx, a, rowB.id, "x"));
    await inA((tx) => ignoreStillUnmatched(tx, a, rowA.id, "by_person"));
    const rows = await asOwner(() => raw.select().from(inboxItems));
    const status = (id: string) => rows.find((r) => r.id === id)?.status;
    expect(status(rowA.id)).toBe(INBOX_ITEM_STATUS.IGNORED);
    expect(status(rowB.id)).toBe(INBOX_ITEM_STATUS.UNMATCHED);

    const rowA2 = await asOwner(() =>
      storedRow(raw, a, { sourceUid: "UID-ROLE" }),
    );
    expect(await inA((tx) => hasIgnoredSibling(tx, a, rowA2))).toBe(true);

    const flagId = await inA((tx) =>
      raiseSourceReview(tx, a, { id: rowA2.id, amount: "1.00" }, null),
    );
    const [flag] = await asOwner(() =>
      raw.select().from(documentFlags).where(eq(documentFlags.id, flagId)),
    );
    expect(flag.orgId).toBe(a);
    const made = await inA((tx) =>
      createFlag(tx, a, DOCUMENT_FLAG_KIND.SOURCE_REVIEW, null, {
        id: rowA2.id,
        amount: "1.00",
      }),
    );
    expect(made).toBe(flagId);
  });

  it("looks up a submitted invoice and a flag target only inside its own organisation", async () => {
    const [invoiceA, invoiceB, billA, creditA, billB] = await asOwner(
      async () => {
        const invoiceA = await seedInvoice(raw, a, { total: "222.00" });
        const invoiceB = await seedInvoice(raw, b);
        await raw.insert(countryIntegrationSubmissions).values([
          {
            orgId: a,
            countryCode: "GR",
            kind: "mydata",
            documentId: invoiceA.id,
            externalId: "MARK-ROLE",
          },
          {
            orgId: b,
            countryCode: "GR",
            kind: "mydata",
            documentId: invoiceB.id,
            externalId: "MARK-ROLE-B",
          },
        ]);
        return [
          invoiceA,
          invoiceB,
          await seedBill(raw, a, { total: "111.00" }),
          await seedCreditNote(raw, a, { total: "333.00" }),
          await seedBill(raw, b, { total: "444.00" }),
        ] as const;
      },
    );
    expect(await inA((tx) => findSubmittedInvoice(tx, a, "MARK-ROLE"))).toBe(
      invoiceA.id,
    );
    expect(await inA((tx) => findSubmittedInvoice(tx, a, "MARK-ROLE-B"))).toBe(
      null,
    );

    // createFlag reads the target's own total through `canonicalOf`.
    const targets = [
      { type: "expense" as const, id: billA.id },
      { type: "invoice" as const, id: invoiceA.id },
      { type: "credit_note" as const, id: creditA.id },
    ];
    const seen: (string | null)[] = [];
    for (const target of targets) {
      const row = await asOwner(() => storedRow(raw, a));
      const id = await inA((tx) =>
        createFlag(tx, a, DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE, target, {
          id: row.id,
          amount: "1.00",
        }),
      );
      const [flag] = await asOwner(() =>
        raw.select().from(documentFlags).where(eq(documentFlags.id, id)),
      );
      seen.push(
        (flag.detailJson as { canonicalAmount: string | null }).canonicalAmount,
      );
    }
    expect(seen).toEqual(["111.00", "222.00", "333.00"]);
    // The database refuses a document of another organisation as a target.
    for (const target of [
      { type: "invoice" as const, id: invoiceB.id },
      { type: "expense" as const, id: billB.id },
    ]) {
      const foreignRow = await asOwner(() => storedRow(raw, a));
      await expect(
        inA((tx) =>
          createFlag(tx, a, DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE, target, {
            id: foreignRow.id,
            amount: "1.00",
          }),
        ),
      ).rejects.toThrow();
    }
  });

  it("locks and matches only inside its own organisation", async () => {
    const [mine, theirs] = await asOwner(async () => [
      await seedBill(raw, a),
      await seedBill(raw, b),
    ]);
    expect((await inA((tx) => lockBill(tx, a, mine.id)))?.id).toBe(mine.id);
    expect(await inA((tx) => lockBill(tx, a, theirs.id))).toBeNull();

    await asOwner(async () => {
      for (const [orgId, displayName, vatNumber] of [
        [a, "Alpha", "111111111"],
        [b, "Bravo", "222222222"],
      ]) {
        await insertContact(
          raw,
          { orgId, displayName, type: "supplier", countryCode: "GR" },
          { vatNumber },
        );
      }
    });
    expect(
      (await inA((tx) => matchSupplier(tx, a, "111111111", null)))?.displayName,
    ).toBe("Alpha");
    expect(
      await inA((tx) => matchSupplier(tx, a, "222222222", null)),
    ).toBeNull();
  });
});

describe("the entry points of the engine", () => {
  const rowOf = async (id: string) =>
    (await raw.select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

  it("never read another organisation's record", async () => {
    const [mine, theirs] = await asOwner(async () => [
      await storedRow(raw, a),
      await storedRow(raw, b),
    ]);
    const prepare = vi.fn();
    expect(await resumeSourceRecord(a, theirs.id)).toBeNull();
    expect(await planBillFromRecord(a, theirs.id, prepare)).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    // The same call on its own record settles it.
    expect(await resumeSourceRecord(a, mine.id)).toMatchObject({
      inboxItemId: mine.id,
      kind: expect.not.stringMatching("unmatched"),
    });
    const after = await asOwner(() => rowOf(theirs.id));
    expect(after).toEqual(theirs);
  });

  it("never write another organisation's record", async () => {
    const unread = { source: "mailbox" as const, amount: null };
    const [mine, theirs, mineSynced, theirsSynced] = await asOwner(async () => [
      await storedRow(raw, a, unread),
      await storedRow(raw, b, unread),
      await storedRow(raw, a),
      await storedRow(raw, b),
    ]);
    const read = {
      kind: "receipt" as const,
      amount: "62.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: null,
      counterpartyName: null,
      counterpartyTaxId: null,
    };
    const stated = (externalRef: string | null) => ({
      source: "mydata_received" as const,
      direction: "purchase" as const,
      externalRef: externalRef!,
      amount: "62.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      rawPayload: {},
    });

    expect(await completeSourceRecord(a, theirs.id, read)).toEqual({
      kind: "not_found",
    });
    expect(
      await refreshStoredRow(
        a,
        theirsSynced.id,
        stated(theirsSynced.externalRef),
      ),
    ).toBeNull();
    for (const row of [theirs, theirsSynced]) {
      expect(await asOwner(() => rowOf(row.id))).toEqual(row);
    }
    // The same calls on its own records write.
    await completeSourceRecord(a, mine.id, read);
    await refreshStoredRow(a, mineSynced.id, stated(mineSynced.externalRef));
    for (const row of [mine, mineSynced]) {
      expect((await asOwner(() => rowOf(row.id))).amount).toBe("62.00");
    }
  });
});

describe("no exchange rate call runs inside a scope", () => {
  it("reads the base currency in the scope and asks for the rate after", async () => {
    const base = await inA((tx) => orgCurrencyOf(tx, a));
    expect(rateSeen).toEqual([]);
    expect(
      await hasRealRate(base, { currency: "USD", issueDate: "2026-03-10" }),
    ).toBe(true);
    expect(rateSeen).toEqual([{ inScope: false }]);
  });

  it("refuses the rate inside a scope, EUR included", async () => {
    await inA(async () => {
      for (const currency of ["EUR", "USD"]) {
        await expect(
          hasRealRate("EUR", { currency, issueDate: "2026-03-10" }),
        ).rejects.toThrow(/tenant scope/);
      }
    });
    expect(rateSeen).toEqual([]);
  });
});
