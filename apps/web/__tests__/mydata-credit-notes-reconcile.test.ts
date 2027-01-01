import { raiseAmountMismatch } from "@/lib/inbox/amount-mismatch";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { purchasesOf, seedBill, vatEntered } from "./helpers/purchase-view";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { PrepareFromRow } from "@/lib/inbox";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// A credit note and its negative expense are one document, whichever arrives
// first. Amounts compare unsigned, against negative expenses only.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    received: vi.fn(),
    transmitted: vi.fn(),
    loadMydataConfig: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
// A booking that fails after its insert: the card of a mismatch is written there.
vi.mock("@/lib/inbox/amount-mismatch", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/inbox/amount-mismatch")>();
  return {
    ...actual,
    raiseAmountMismatch: vi.fn(actual.raiseAmountMismatch),
  };
});
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => {
  const actual = await orig<typeof import("@opentab/country-gr/mydata")>();
  return {
    ...actual,
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.received(c, op, q),
  };
});

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};
const year = new Date().getUTCFullYear();

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
// 1,000.00 gross: 806.45 net and 193.55 VAT.
const THOUSAND: InvoiceSpec["lines"] = [{ net: "806.45", vat: "193.55" }];
const credit = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { lines: THOUSAND, type: "5.1", ...spec });

const expenseRows = () => purchasesOf(db(), orgId);
const sourceRows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
/**
 * "Not a duplicate" only exists on a possible_duplicate card; a credit note of
 * other values is an amount_mismatch. Turn the card into a possible_duplicate
 * with reason no_tax_id.
 */
async function asDuplicate(flagId: string) {
  await db()
    .update(documentFlags)
    .set({ kind: "possible_duplicate", detailJson: { reason: "no_tax_id" } })
    .where(eq(documentFlags.id, flagId));
}
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const next = (...docs: ReturnType<typeof invoice>[]) =>
  m.received.mockResolvedValueOnce(page(docs));
/** The negative expense of credit(2): number "A 0002" from the default issuer. */
const typedCredit = (overrides: Parameters<typeof seedBill>[2] = {}) =>
  seedBill(db(), orgId, {
    contactName: "Supplier SA",
    contactVatNumber: "123456789",
    supplierInvoiceNumber: "A 0002",
    expenseDate: `${year}-03-10`,
    total: "-1000.00",
    subtotal: "-806.45",
    taxAmount: "-193.55",
    ...overrides,
  });

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `credit-reconcile-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("AC-7 (#739): a supplier credit note and its negative expense are one document", () => {
  it("the expense came first: the credit note links to it, nothing new is booked", async () => {
    const typed = await typedCredit();
    next(credit(2));
    await sync();

    expect(await expenseRows()).toHaveLength(1);
    expect(await flagRows()).toHaveLength(0);
    const [row] = await sourceRows();
    expect(row.documentId).toBe(typed.id);
  });

  it("the credit note came first: a second record of it links to the same expense", async () => {
    next(credit(2));
    await sync();
    const [expense] = await expenseRows();
    expect(expense.total).toBe("-1000.00");

    const prepare = vi.fn();
    const { ingestSourceRecord } = await import("@/lib/inbox");
    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        direction: "purchase",
        kind: "credit_note",
        externalRef: "OTHER-CR-1",
        counterpartyTaxId: "123456789",
        counterpartyName: "Supplier SA",
        amount: "1000.00",
        issueDate: `${year}-03-10`,
        documentNumber: "A 0002",
      }),
      { prepare },
    );

    expect(outcome).toMatchObject({ kind: "linked", expenseId: expense.id });
    expect(prepare).not.toHaveBeenCalled();
    expect(await expenseRows()).toHaveLength(1);
  });

  it("a negative expense with another amount is flagged, not linked or doubled", async () => {
    const typed = await typedCredit({
      total: "-900.00",
      subtotal: "-900.00",
      taxAmount: "0.00",
    });
    next(credit(2));
    await sync();

    expect(await expenseRows()).toHaveLength(1);
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "amount_mismatch",
      documentId: typed.id,
    });
    expect(flag.detailJson).toHaveProperty("differences", [
      { field: "amount", ours: "900.00", theirs: "1000.00" },
      { field: "vat", ours: "0.00", theirs: "193.55" },
    ]);
    const [row] = await sourceRows();
    expect(row.documentId).toBeNull();
  });

  it('"Not a duplicate" on that flag books the credit note as its own negative expense', async () => {
    await typedCredit({
      total: "-900.00",
      subtotal: "-900.00",
      taxAmount: "0.00",
    });
    next(credit(2));
    await sync();
    const [flag] = await flagRows();
    await asDuplicate(flag.id);

    const { resolveFlag } = await import("./helpers/inbox-writers");
    const { prepareReceivedFromRow } = await import(`${base}/received-builder`);
    const result = await resolveFlag(
      orgId,
      flag.id,
      "not_duplicate",
      undefined,
      undefined,
      prepareReceivedFromRow,
    );

    expect(result.kind).toBe("created");
    expect((await expenseRows()).map((e) => e.total).sort()).toEqual([
      "-1000.00",
      "-900.00",
    ]);
    const [closed] = await flagRows();
    expect(closed.status).toBe("resolved");
    const [row] = await sourceRows();
    expect(row.documentId).not.toBeNull();
  });

  it('a same-UID credit note with another amount: "Not a duplicate" books its own expense and closes the card', async () => {
    next({ ...credit(2), uid: "UID-CN" });
    await sync();
    const [first] = await expenseRows();
    next({
      ...credit(3, { lines: [{ net: "500.00", vat: "120.00" }] }),
      uid: "UID-CN",
    });
    await sync();

    const [flag] = await flagRows();
    expect(flag.kind).toBe("amount_mismatch");
    await asDuplicate(flag.id);

    const { draftKeyFor } = await import("@/lib/inbox");
    const { resolveFlag } = await import("./helpers/inbox-writers");
    const { prepareReceivedFromRow } = await import(`${base}/received-builder`);
    const result = await resolveFlag(
      orgId,
      flag.id,
      "not_duplicate",
      undefined,
      undefined,
      prepareReceivedFromRow,
    );

    expect(result.kind).toBe("created");
    expect((await expenseRows()).map((e) => e.total).sort()).toEqual([
      "-1000.00",
      "-620.00",
    ]);
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0].status).toBe("resolved");
    expect(flags.filter((f) => f.status === "open")).toHaveLength(0);

    const all = await expenseRows();
    const own = all.find((e) => e.id !== first.id)!;
    const [secondRow] = (await sourceRows()).filter(
      (r) => r.externalRef === mark(3),
    );
    expect(own.importIdempotencyKey).toBe(
      draftKeyFor(secondRow, { own: true }),
    );
    expect(secondRow.status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect(secondRow.documentId).toBe(own.id);
    const [firstAfter] = all.filter((e) => e.id === first.id);
    expect(firstAfter).toEqual(first);
  });

  it("a same-UID credit note with the same values still links to the sibling", async () => {
    next({ ...credit(2), uid: "UID-SAME" });
    await sync();
    next({ ...credit(3), uid: "UID-SAME" });
    await sync();

    const rows = await expenseRows();
    expect(rows).toHaveLength(1);
    expect(await flagRows()).toHaveLength(0);
    const sources = await sourceRows();
    expect(sources).toHaveLength(2);
    for (const row of sources) expect(row.documentId).toBe(rows[0].id);
  });

  it('"Not a duplicate" never links back to the expense the person rejected, even once its values agree', async () => {
    const typed = await typedCredit({
      total: "-900.00",
      subtotal: "-900.00",
      taxAmount: "0.00",
    });
    next(credit(2));
    await sync();
    const [flag] = await flagRows();
    await asDuplicate(flag.id);
    await vatEntered(db(), orgId, typed.id, {
      rate: "24.00",
      net: "806.45",
      vat: "193.55",
    });
    const [typedBefore] = await expenseRows();

    const { resolveFlag } = await import("./helpers/inbox-writers");
    const { prepareReceivedFromRow } = await import(`${base}/received-builder`);
    const result = await resolveFlag(
      orgId,
      flag.id,
      "not_duplicate",
      undefined,
      undefined,
      prepareReceivedFromRow,
    );

    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    expect(result.expenseId).not.toBe(typed.id);
    const all = await expenseRows();
    expect(all).toHaveLength(2);
    expect(all.find((e) => e.id === typed.id)).toEqual(typedBefore);
    const [row] = await sourceRows();
    expect(row.status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect(row.documentId).toBe(result.expenseId);
    expect((await flagRows())[0].status).toBe("resolved");
  });

  describe('"Not a duplicate" on a credit note flag', () => {
    /** Same-number negative expense of another amount: the sync raises the flag. */
    async function flaggedCredit() {
      await typedCredit({
        total: "-900.00",
        subtotal: "-900.00",
        taxAmount: "0.00",
      });
      next(credit(2));
      await sync();
      const [flag] = await flagRows();
      await asDuplicate(flag.id);
      return flag;
    }
    const resolve = async (
      flagId: string,
      wrap: (real: PrepareFromRow) => PrepareFromRow = (real) => real,
    ) => {
      const { resolveFlag } = await import("./helpers/inbox-writers");
      const { prepareReceivedFromRow } = await import(
        `${base}/received-builder`
      );
      return resolveFlag(
        orgId,
        flagId,
        "not_duplicate",
        undefined,
        undefined,
        wrap(prepareReceivedFromRow),
      );
    };

    it("an issued credit note is refused as on main, nothing booked, flag open", async () => {
      const flag = await flaggedCredit();
      await db()
        .update(inboxItems)
        .set({
          source: "mydata_transmitted",
          direction: "sale",
          kind: "credit_note",
        })
        .where(eq(inboxItems.orgId, orgId));
      const before = (await expenseRows()).length;

      // A sale card never becomes an expense: the button table refuses it.
      expect(await resolve(flag.id)).toEqual({ kind: "unsupported" });
      expect(await expenseRows()).toHaveLength(before);
      expect((await flagRows())[0].status).toBe("open");
    });

    it("a failure after the booking leaves no expense and the flag open", async () => {
      const flag = await flaggedCredit();
      const before = (await expenseRows()).length;

      await expect(
        resolve(flag.id, (real) => async (row) => {
          const plan = await real(row);
          if ("refused" in plan) return plan;
          vi.mocked(raiseAmountMismatch).mockRejectedValueOnce(
            new Error("boom"),
          );
          return { ...plan, mismatch: true };
        }),
      ).rejects.toThrow("boom");
      expect(await expenseRows()).toHaveLength(before);
      expect((await flagRows())[0].status).toBe("open");
      const [row] = await sourceRows();
      expect(row.documentId).toBeNull();
    });

    it("a flag closed meanwhile books nothing", async () => {
      const flag = await flaggedCredit();
      const before = (await expenseRows()).length;

      const result = await resolve(flag.id, (real) => async (row) => {
        await db()
          .update(documentFlags)
          .set({ status: "dismissed" })
          .where(eq(documentFlags.id, flag.id));
        return real(row);
      });
      expect(result).toEqual({
        kind: "unsupported",
        reason: "already_settled",
      });
      expect(await expenseRows()).toHaveLength(before);
    });

    it("two same-UID credit notes flagged together: the second settles to the first's expense, a repeat is not_found", async () => {
      await typedCredit({
        total: "-900.00",
        subtotal: "-900.00",
        taxAmount: "0.00",
      });
      next({ ...credit(2), uid: "UID-TWIN" });
      await sync();
      next({ ...credit(3, { aa: "0002" }), uid: "UID-TWIN" });
      await sync();
      const [f1, f2] = await flagRows();
      await asDuplicate(f1.id);
      await asDuplicate(f2.id);
      expect(f1.status).toBe("open");
      expect(f2.status).toBe("open");
      const before = (await expenseRows()).length;

      const first = await resolve(f1.id);
      expect(first.kind).toBe("created");
      const second = await resolve(f2.id);
      if (first.kind !== "created") throw new Error("expected created");
      expect(second).toEqual({ kind: "linked", expenseId: first.expenseId });
      expect(await expenseRows()).toHaveLength(before + 1);
      for (const row of await sourceRows()) {
        expect(row.status).toBe(INBOX_ITEM_STATUS.MATCHED);
      }
      expect((await flagRows()).map((f) => f.status)).toEqual([
        "resolved",
        "resolved",
      ]);
      expect(await resolve(f2.id)).toEqual({
        kind: "unsupported",
        reason: "already_settled",
      });
    });

    it("a later record of the own-key amount links to that expense and raises no flag", async () => {
      next({ ...credit(2), uid: "UID-OWN" });
      await sync();
      next({
        ...credit(3, { lines: [{ net: "500.00", vat: "120.00" }] }),
        uid: "UID-OWN",
      });
      await sync();
      const [flag] = await flagRows();
      await asDuplicate(flag.id);
      expect((await resolve(flag.id)).kind).toBe("created");
      expect(await expenseRows()).toHaveLength(2);

      next({
        ...credit(4, { lines: [{ net: "500.00", vat: "120.00" }] }),
        uid: "UID-OWN",
      });
      await sync();

      expect(await expenseRows()).toHaveLength(2);
      expect(
        (await flagRows()).filter((f) => f.status === "open"),
      ).toHaveLength(0);
      const third = (await sourceRows()).find(
        (r) => r.externalRef === mark(4),
      )!;
      const own = (await sourceRows()).find((r) => r.externalRef === mark(3))!;
      expect(third.documentId).toBe(own.documentId);
    });

    it("a payload that cannot be read is unsupported with its reason, not thrown", async () => {
      const flag = await flaggedCredit();
      await db()
        .update(inboxItems)
        .set({ rawPayloadJson: null })
        .where(eq(inboxItems.orgId, orgId));

      expect(await resolve(flag.id)).toEqual({
        kind: "unsupported",
        reason: "incomplete",
      });
      expect((await flagRows())[0].status).toBe("open");
    });

    it("lines that do not add up are unsupported with their reason", async () => {
      const flag = await flaggedCredit();
      const [row] = await sourceRows();
      const payload = row.rawPayloadJson as {
        invoiceSummary: { totalNetValue: number };
      };
      await db()
        .update(inboxItems)
        .set({
          rawPayloadJson: {
            ...payload,
            invoiceSummary: { ...payload.invoiceSummary, totalNetValue: 5 },
          },
        })
        .where(eq(inboxItems.id, row.id));

      expect(await resolve(flag.id)).toEqual({
        kind: "unsupported",
        reason: "credit_totals",
      });
      expect((await flagRows())[0].status).toBe("open");
    });
  });

  it("a positive expense of the same number and amount is never the credit note", async () => {
    await typedCredit({
      total: "1000.00",
      subtotal: "806.45",
      taxAmount: "193.55",
    });
    next(credit(2));
    await sync();

    expect((await expenseRows()).map((e) => e.total).sort()).toEqual([
      "-1000.00",
      "1000.00",
    ]);
    expect(await flagRows()).toHaveLength(0);
  });
});
