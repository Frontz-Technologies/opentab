import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  expenseAttachments,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, hook, inject } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  /** Runs once, after the draft is prepared and before anything is written. */
  hook: { after: null as null | (() => Promise<void>) },
  /** Makes the link step die, as a crash between draft and link would. */
  inject: { failLink: false },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/documents/draft-expense", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/documents/draft-expense")>();
  return {
    ...real,
    prepareExpenseFromRecord: async (
      ...args: Parameters<typeof real.prepareExpenseFromRecord>
    ) => {
      const prepared = await real.prepareExpenseFromRecord(...args);
      const run = hook.after;
      hook.after = null;
      await run?.();
      return prepared;
    },
  };
});
vi.mock("@/lib/documents/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/documents/link")>();
  return {
    ...real,
    linkDocumentToExpense: async (
      ...args: Parameters<typeof real.linkDocumentToExpense>
    ) => {
      if (inject.failLink) throw new Error("process killed");
      return real.linkDocumentToExpense(...args);
    },
  };
});

import {
  completeSourceRecord,
  createExpenseFromSourceRecord,
  draftKeyFor,
  setReadState,
  stageSourceFile,
} from "@/lib/documents";

// "Create expense" on an unread file while the reader saves a reading, and
// when the work dies half-way.

describe("Create expense on an unread file", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "unread-race");
  });
  afterAll(async () => {
    await teardown();
  });
  afterEach(() => {
    hook.after = null;
    inject.failLink = false;
  });

  async function stageUnread() {
    n += 1;
    const out = await stageSourceFile(orgId, {
      buffer: Buffer.from(`%PDF-1.7 race ${n}`),
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `race-${n}`,
      mailDate: "2026-03-09",
    });
    if (out.kind !== "staged") throw new Error("expected staged");
    await setReadState(orgId, out.inboundDocumentId, "incomplete");
    return out.inboundDocumentId;
  }
  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];
  const expensesOf = () =>
    dbHolder.current.select().from(expenses).where(eq(expenses.orgId, orgId));

  it("loses the claim when an amount was saved in between, and leaves no draft", async () => {
    const id = await stageUnread();
    hook.after = async () => {
      await dbHolder.current
        .update(inboundDocuments)
        .set({ amount: "50.00", issueDate: "2026-03-10" })
        .where(eq(inboundDocuments.id, id));
    };

    const result = await createExpenseFromSourceRecord(orgId, id);

    expect(result.kind).toBe("not_found");
    expect((await rowOf(id)).matchedExpenseId).toBeNull();
    expect(await expensesOf()).toHaveLength(0);
  });

  it("leaves one expense of the read amount when the reader settles the file in between", async () => {
    const id = await stageUnread();
    hook.after = async () => {
      const outcome = await completeSourceRecord(orgId, id, {
        kind: "invoice",
        amount: "123",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "RACE 1",
        counterpartyName: "Supplier SA",
        counterpartyTaxId: "EL123456789",
      });
      expect(outcome.kind).toBe("created");
    };

    const result = await createExpenseFromSourceRecord(orgId, id);

    // The reader got there first: Create finds the file settled.
    expect(result.kind).toBe("not_found");
    const [expense, ...others] = await expensesOf();
    expect(others).toHaveLength(0);
    expect(Number(expense.total)).toBe(123);
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: expense.id,
      linkMethod: "new",
    });
    const files = await dbHolder.current
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.inboundDocumentId, id));
    expect(files).toHaveLength(1);
  });

  it("leaves nothing behind when the work dies between the draft and the link, and a second try works", async () => {
    const id = await stageUnread();
    const before = (await expensesOf()).length;
    inject.failLink = true;

    await expect(createExpenseFromSourceRecord(orgId, id)).rejects.toThrow(
      "process killed",
    );

    expect(await expensesOf()).toHaveLength(before);
    expect(await rowOf(id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      matchedExpenseId: null,
      amount: null,
    });

    inject.failLink = false;
    const again = await createExpenseFromSourceRecord(orgId, id);
    expect(again.kind).toBe("created");
    expect(await expensesOf()).toHaveLength(before + 1);
  });

  it("does not adopt a 0.00 draft an older try left under the file's key", async () => {
    const id = await stageUnread();
    const [staged] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id));
    const orphan = await seedExpense(dbHolder.current, orgId, {
      total: "0.00",
      subtotal: "0.00",
      taxAmount: "0.00",
      contactVatNumber: null,
      supplierInvoiceNumber: null,
      importIdempotencyKey: draftKeyFor(staged),
    });

    const outcome = await completeSourceRecord(orgId, id, {
      kind: "invoice",
      amount: "123",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: "RACE 2",
      counterpartyName: "Supplier SA",
      counterpartyTaxId: "EL123456789",
    });

    // The draft under the file's key is checked like any other: it differs, so
    // a person decides and nothing is linked to it.
    expect(outcome.kind).toBe("flagged");
    const row = await rowOf(id);
    expect(row.matchedExpenseId).toBeNull();
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, id));
    expect(flag.expenseId).toBe(orphan.id);
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
  });
});
