import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  CREDIT_NOTE_STATUS,
  creditNotes,
  inboundDocuments,
  invoices,
  INVOICE_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  saleRow,
  seedCreditNote,
  seedInvoice,
  seedOrg,
} from "./helpers/documents-fixtures";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

const { beforeLock } = vi.hoisted(() => ({
  beforeLock: { run: null as null | (() => Promise<void>) },
}));
// A hook that runs between the status check and the transaction of a delete.
vi.mock("@/lib/db", () => ({
  get db() {
    const real = dbHolder.current;
    return new Proxy(real, {
      get: (target, prop, receiver) =>
        prop === "transaction"
          ? async (...args: unknown[]) => {
              await beforeLock.run?.();
              return (target.transaction as (...a: unknown[]) => unknown)(
                ...args,
              );
            }
          : Reflect.get(target, prop, receiver),
    });
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));

import { deleteInvoice } from "@/app/(app)/invoices/actions";
import { deleteCreditNoteRow } from "@/lib/invoicing";

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let slug = 0;

const session = (orgId: string) => ({
  org: { id: orgId },
  user: { id: "00000000-0000-4000-8000-000000000001" },
  role: "owner",
});
const rowOf = async (id: string) =>
  (
    await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id))
  )[0];

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

describe("deleting an invoice keeps the linked records in step", () => {
  it("DL-2 marks the linked record deleted, and an unlinked invoice still deletes", async () => {
    const orgId = await seedOrg(db(), `del-inv-${++slug}`);
    getSessionMock.mockResolvedValue(session(orgId));
    const linked = await seedInvoice(db(), orgId, {
      status: INVOICE_STATUS.DRAFT,
    });
    const row = await saleRow(db(), orgId, {
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedInvoiceId: linked.id,
    });
    expect(await deleteInvoice(linked.id)).toEqual({ success: true });
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "user_deleted",
      matchedInvoiceId: null,
    });
    expect(
      await db().select().from(invoices).where(eq(invoices.id, linked.id)),
    ).toHaveLength(0);

    const plain = await seedInvoice(db(), orgId, {
      status: INVOICE_STATUS.DRAFT,
      invoiceNumber: "B 1",
    });
    expect(await deleteInvoice(plain.id)).toEqual({ success: true });
  });

  it("DL-5 an invoice issued after the status check is not deleted", async () => {
    const orgId = await seedOrg(db(), `del-inv-${++slug}`);
    getSessionMock.mockResolvedValue(session(orgId));
    const invoice = await seedInvoice(db(), orgId, {
      status: INVOICE_STATUS.DRAFT,
    });
    const row = await saleRow(db(), orgId, {
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedInvoiceId: invoice.id,
    });
    beforeLock.run = async () => {
      beforeLock.run = null;
      await db()
        .update(invoices)
        .set({ status: INVOICE_STATUS.SENT })
        .where(eq(invoices.id, invoice.id));
    };
    expect((await deleteInvoice(invoice.id)).success).toBe(false);
    expect(
      await db().select().from(invoices).where(eq(invoices.id, invoice.id)),
    ).toHaveLength(1);
    expect((await rowOf(row.id)).status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
  });

  it("DL-3 a deleted invoice's record arriving again is not linked to the deleted id", async () => {
    const orgId = await seedOrg(db(), `del-inv-${++slug}`);
    getSessionMock.mockResolvedValue(session(orgId));
    const invoice = await seedInvoice(db(), orgId, {
      status: INVOICE_STATUS.DRAFT,
    });
    await deleteInvoice(invoice.id);
    const { reconcileDocument, identityOfRow } =
      await import("@/lib/documents");
    const again = await saleRow(db(), orgId);
    expect(
      await reconcileDocument(dbHolder.current, orgId, identityOfRow(again)),
    ).toEqual({
      kind: "new",
    });
  });

  it("DL-4 another organisation's invoice, credit note and records are untouched", async () => {
    const a = await seedOrg(db(), `del-inv-${++slug}`);
    const b = await seedOrg(db(), `del-inv-${++slug}`);
    getSessionMock.mockResolvedValue(session(a));
    const invoice = await seedInvoice(db(), b, {
      status: INVOICE_STATUS.DRAFT,
    });
    const credit = await seedCreditNote(db(), b, {
      status: CREDIT_NOTE_STATUS.DRAFT,
    });
    const rows = [
      await saleRow(db(), b, {
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedInvoiceId: invoice.id,
      }),
      await saleRow(db(), b, {
        kind: "credit_note",
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedCreditNoteId: credit.id,
      }),
    ];
    expect((await deleteInvoice(invoice.id)).success).toBe(false);
    await deleteCreditNoteRow(a, credit.id);
    for (const r of rows) {
      expect((await rowOf(r.id)).status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    }
    expect(
      await db()
        .select()
        .from(creditNotes)
        .where(eq(creditNotes.id, credit.id)),
    ).toHaveLength(1);
  });
});
