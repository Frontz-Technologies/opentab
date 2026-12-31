import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";
import { purchaseLines, purchasesOf } from "./helpers/purchase-view";

/**
 * With no keyed draft to adopt, a fresh draft starts at 0.00 VAT (the record's
 * amount is the line, inclusive). If the fill gives it the record's VAT, the
 * expense is created; if nothing fills it, no expense is made, the row gets
 * amount_mismatch and stays unmatched.
 */
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
// One turn per organisation at a time; a nested call of the holder runs at once.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
}));

import { raiseAmountMismatch } from "@/lib/inbox";
import { normalizeDocumentNumber } from "@/lib/books";
import { createExpenseFromSourceRecord } from "./helpers/inbox-writers";

const provider = "../lib/country/providers/gr/integrations/mydata/inbound";
const { fillMissingVat } = await import(`${provider}/fill-vat`);

describe("create expense from a document: the fresh draft's VAT cannot match", () => {
  let teardown: () => Promise<void>;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  async function seedDoc(overrides = {}, forOrg: string) {
    counter += 1;
    const [row] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: forOrg,
        kind: "bill",
        source: "mydata_received",
        externalRef: `FRESH-VAT-${counter}`,
        counterpartyTaxId: "EL123456789",
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: normalizeDocumentNumber("TPY 0012"),
        ...overrides,
      })
      .returning();
    return row;
  }

  it("flags the row when the record states a VAT the fresh draft cannot book", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-one");
    // No keyed draft is left behind, so a fresh one is made. The record states
    // a VAT the fresh draft (0.00) disagrees with.
    const doc = await seedDoc({ bookedVat: "30.00" }, org);

    const result = await createExpenseFromSourceRecord(org, doc.id);

    expect(result).toEqual({
      kind: "unsupported",
      reason: "amount_mismatch",
    });
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      status: DOCUMENT_FLAG_STATUS.OPEN,
      documentId: null,
      inboxItemId: doc.id,
    });
    // The record shows both VATs, so the user can decide.
    expect(flag.detailJson).toMatchObject({
      documentVat: "30.00",
      canonicalVat: "0.00",
      reason: "draft_vat_differs",
    });

    // No draft was made: the row is still unmatched and unlinked.
    const [after] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, doc.id));
    expect(after.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    expect(after.documentId).toBeNull();

    // No bill was created.
    const rows = await purchasesOf(dbHolder.current, org);
    expect(rows).toHaveLength(0);
  });

  it("books a fresh draft with the record's VAT when afterLink fills it", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-fill");
    const doc = await seedDoc(
      {
        bookedVat: "24.00",
        rawPayloadJson: invoice("400000000000001", {
          lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
        }),
      },
      org,
    );

    const result = await createExpenseFromSourceRecord(org, doc.id, {
      afterLink: fillMissingVat,
    });

    expect(result).toEqual({ kind: "created", expenseId: expect.any(String) });

    const [bill] = await purchasesOf(dbHolder.current, org);
    expect(bill).toMatchObject({ total: "124.00", taxAmount: "24.00" });
    const lines = await purchaseLines(dbHolder.current, bill.id);
    expect(lines.map((l) => l.taxAmount)).toEqual(["24.00"]);

    const [after] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, doc.id));
    expect(after.documentId).toBe(bill.id);

    const flags = await dbHolder.current
      .select({ id: documentFlags.id })
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flags).toHaveLength(0);
  });

  it("closes the named possible_duplicate card when the fresh draft's VAT cannot match, leaving one open card", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-close");
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboxItemId: doc.id,
        detailJson: {},
      })
      .returning();

    const result = await createExpenseFromSourceRecord(org, doc.id, {
      closeFlagId: named.id,
    });

    expect(result).toEqual({ kind: "unsupported", reason: "amount_mismatch" });
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    const open = flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN);
    expect(open).toHaveLength(1);
    expect(open[0].kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flags.find((f) => f.id === named.id)?.status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
    const rows = await purchasesOf(dbHolder.current, org);
    expect(rows).toHaveLength(0);
  });

  it("keeps the named card open when the amount_mismatch card was already handled", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-handled");
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboxItemId: doc.id,
        detailJson: {},
      })
      .returning();
    await dbHolder.current.insert(documentFlags).values({
      orgId: org,
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      inboxItemId: doc.id,
      detailJson: {},
      status: DOCUMENT_FLAG_STATUS.DISMISSED,
    });

    const result = await createExpenseFromSourceRecord(org, doc.id, {
      closeFlagId: named.id,
    });

    expect(result).toEqual({ kind: "unsupported", reason: "amount_mismatch" });
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    const open = flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN);
    expect(open).toHaveLength(1);
    expect(open[0].id).toBe(named.id);
  });

  it("raises the card and closes the named flag in one transaction", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-atomic");
    const doc = await seedDoc({}, org);
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboxItemId: doc.id,
        detailJson: {},
      })
      .returning();
    const raise = (tx: unknown) =>
      raiseAmountMismatch(tx as never, org, {
        documentId: null,
        inboxItemId: doc.id,
        documentAmount: "124.00",
        canonicalAmount: null,
        reason: "draft_vat_differs",
        closeFlagId: named.id,
      });

    // The card and the close are one unit: a later failure rolls both back.
    await expect(
      dbHolder.current.transaction(async (tx) => {
        await raise(tx);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const afterRollback = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(afterRollback).toHaveLength(1);
    expect(afterRollback[0]).toMatchObject({
      id: named.id,
      status: DOCUMENT_FLAG_STATUS.OPEN,
    });

    const result = await dbHolder.current.transaction(raise);
    expect(result.created).toBe(true);
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    const open = flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN);
    expect(open).toHaveLength(1);
    expect(open[0].kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flags.find((f) => f.id === named.id)?.status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
  });
});
