import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import type { Db } from "@opentab/db";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentAttachments,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

const { dbHolder, hook, inject } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  /** Runs once, after the item is matched and before anything is written. */
  hook: { after: null as null | ((tx: Db) => Promise<void>) },
  /** Makes the link step die, as a crash between bill and link would. */
  inject: { failLink: false },
}));

// PGlite has one connection, so the real advisory lock is not available.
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
vi.mock("@/lib/inbox/reconcile", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/reconcile")>();
  return {
    ...real,
    reconcileDocument: async (
      ...args: Parameters<typeof real.reconcileDocument>
    ) => {
      const decision = await real.reconcileDocument(...args);
      const run = hook.after;
      hook.after = null;
      // On the connection of the write: PGlite has only one.
      await run?.(args[0]);
      return decision;
    },
  };
});
vi.mock("@/lib/inbox/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/link")>();
  return {
    ...real,
    linkDocumentToBill: async (
      ...args: Parameters<typeof real.linkDocumentToBill>
    ) => {
      if (inject.failLink) throw new Error("process killed");
      return real.linkDocumentToBill(...args);
    },
  };
});

import {
  completeSourceRecord,
  draftKeyFor,
  saveBillForInboxItem,
  setReadState,
  stageSourceFile,
} from "@/lib/inbox";
import { createBillFromRecord } from "./helpers/inbox-writers";
import { orgScope } from "./helpers/org-scope";

// An unread file a person settles while the reader saves its own reading, and
// when the work dies half-way.

describe("settling an unread file", () => {
  let teardown: () => Promise<void>;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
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
    const orgId = await seedOrg(dbHolder.current, `unread-race-${n}`);
    const out = await stageSourceFile(
      orgScope(dbHolder.current, orgId),
      orgId,
      {
        buffer: Buffer.from(`%PDF-1.7 race ${n}`),
        name: "bill.pdf",
        mimeType: "application/pdf",
        externalRef: `race-${n}`,
        mailDate: "2026-03-09",
      },
    );
    if (out.kind !== "staged") throw new Error("expected staged");
    await setReadState(dbHolder.current, orgId, out.inboxItemId, "incomplete");
    return { orgId, id: out.inboxItemId };
  }
  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, id))
    )[0];
  const billsOf = (orgId: string) => purchasesOf(dbHolder.current, orgId);

  /** What the reader saves once it has read the file. */
  const read = (orgId: string, id: string) =>
    completeSourceRecord(orgId, id, {
      kind: "invoice",
      amount: "123",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: "RACE 1",
      counterpartyName: "Supplier SA",
      counterpartyTaxId: "EL123456789",
    });

  const save = (orgId: string, id: string) =>
    saveBillForInboxItem(dbHolder.current, orgId, id, {
      attemptId: "a1",
      total: "99.00",
      document: {
        orgId,
        kind: "bill",
        origin: "mailbox",
        counterpartyName: "Typed supplier",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [
            { name: "Item", quantity: "1", unitPrice: "99.00", taxes: [] },
          ],
        },
      },
    });

  it("does not link from a stale read when an amount was saved in between", async () => {
    const { orgId, id } = await stageUnread();
    await seedBill(dbHolder.current, orgId, {
      supplierInvoiceNumber: "RACE 7",
    });
    await dbHolder.current
      .update(inboxItems)
      .set({
        counterpartyTaxId: "123456789",
        documentNumber: "RACE 7",
        documentNumberNormalized: "RACE7",
        issueDate: "2026-03-10",
      })
      .where(eq(inboxItems.id, id));
    hook.after = async (tx) => {
      await tx
        .update(inboxItems)
        .set({ amount: "50.00" })
        .where(eq(inboxItems.id, id));
    };

    const result = await createBillFromRecord(orgId, id);

    expect(result.kind).toBe("not_found");
    expect((await rowOf(id)).documentId).toBeNull();
    expect(await billsOf(orgId)).toHaveLength(1);
  });

  // The person's save and the reading take the organisation's turn, so the
  // reading cannot fall between the check of the item and the write.
  it("answers with the reader's bill when the reader had the turn first (B79)", async () => {
    const { orgId, id } = await stageUnread();
    expect((await read(orgId, id)).kind).toBe("created");

    const result = await save(orgId, id);

    const [bill, ...others] = await billsOf(orgId);
    expect(others).toHaveLength(0);
    expect(bill.total).toBe("123.00");
    expect(result).toEqual({ kind: "booked", id: bill.id, own: true });
    expect(await rowOf(id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: bill.id,
      linkMethod: "new",
    });
    const files = await dbHolder.current
      .select()
      .from(documentAttachments)
      .where(eq(documentAttachments.documentId, bill.id));
    expect(files).toHaveLength(1);
  });

  it("changes nothing when the reading ends after the person saved (B91)", async () => {
    const { orgId, id } = await stageUnread();
    expect((await save(orgId, id)).kind).toBe("saved");

    await read(orgId, id);

    expect(await billsOf(orgId)).toMatchObject([{ total: "99.00" }]);
    expect(await rowOf(id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      linkMethod: "entered",
    });
  });

  it("leaves nothing behind when the work dies between the bill and the link, and a second try works", async () => {
    const { orgId, id } = await stageUnread();
    inject.failLink = true;

    await expect(save(orgId, id)).rejects.toThrow("process killed");

    expect(await billsOf(orgId)).toHaveLength(0);
    expect(await rowOf(id)).toMatchObject({
      status: INBOX_ITEM_STATUS.UNMATCHED,
      documentId: null,
      amount: null,
    });

    inject.failLink = false;
    expect((await save(orgId, id)).kind).toBe("saved");
    expect(await billsOf(orgId)).toHaveLength(1);
  });

  it("does not adopt a bill with another total left under the file's key", async () => {
    const { orgId, id } = await stageUnread();
    const orphan = await seedBill(dbHolder.current, orgId, {
      contactVatNumber: null,
      contactName: "Somebody else",
      supplierInvoiceNumber: "",
      expenseDate: "2025-05-05",
      total: "7.00",
      taxAmount: "0.00",
      importKey: draftKeyFor(await rowOf(id)),
    });

    const outcome = await read(orgId, id);

    // The bill under the file's key is checked like any other: it differs, so
    // a person decides and nothing is linked to it.
    expect(outcome.kind).toBe("flagged");
    const row = await rowOf(id);
    expect(row.documentId).toBeNull();
    expect(row.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, id));
    expect(flag.documentId).toBe(orphan.id);
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
  });
});
