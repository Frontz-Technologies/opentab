import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  inboxItems,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { editedByPerson, seedBill } from "./helpers/purchase-view";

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
// This stand-in keeps its promise: one turn per organisation at a time.
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const tails = new Map<string, Promise<unknown>>();
  return {
    ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
    withOrgLock: <T>(orgId: string, fn: () => Promise<T>): Promise<T> => {
      const run = (tails.get(orgId) ?? Promise.resolve()).then(fn, fn);
      tails.set(
        orgId,
        run.catch(() => undefined),
      );
      return run;
    },
  };
});

import { normalizeDocumentNumber } from "@/lib/books";
import { createExpenseFromSourceRecord } from "./helpers/inbox-writers";

describe("create expense from a document: the VAT differs", () => {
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
        externalRef: `MISMATCH-${counter}`,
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

  it("flags the VAT mismatch on an edited 0% bill even when the totals agree", async () => {
    const org = await seedOrg(dbHolder.current, "mismatch-one");
    // Same supplier, number, date and total as the record, but the bill
    // books no VAT and was edited, so it can neither link nor take the VAT.
    const bill = await seedBill(dbHolder.current, org, {
      taxRate: "0.00",
      subtotal: "124.00",
      taxAmount: "0.00",
    });
    await editedByPerson(dbHolder.current, org, bill.id);
    const doc = await seedDoc({ bookedVat: "24.00" }, org);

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
      documentId: bill.id,
      inboxItemId: doc.id,
    });
    // The record shows both VATs, so the user can decide.
    expect(flag.detailJson).toMatchObject({
      documentVat: "24.00",
      canonicalVat: "0.00",
    });
  });
});
