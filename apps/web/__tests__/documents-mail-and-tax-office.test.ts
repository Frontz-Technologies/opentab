import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenseAttachments,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";

const { dbHolder, files } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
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
  storeSourceFile: vi.fn(
    async (orgId: string, sha256: string, buffer: Buffer, name: string) => {
      const key = `${orgId}/sources/${sha256}.${name.split(".").pop()}`;
      files.set(key, buffer);
      return key;
    },
  ),
  getFile: vi.fn(async (key: string) => files.get(key)),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  completeSourceRecord,
  ingestSourceRecord,
  READ_STATE,
  saveIncompleteReading,
  stageSourceFile,
  type ReadRecord,
} from "@/lib/documents";

// One bill can reach the books twice: the tax office reports it, and the same
// bill arrives as a mail attachment. Either order gives one expense, and the
// mail's file stays on it.

const buffer = Buffer.from("%PDF-1.7 the supplier bill");
const sha = createHash("sha256").update(buffer).digest("hex");
const read: ReadRecord = {
  kind: "invoice",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-03-10",
  documentNumber: "TPY 0012",
  counterpartyName: "Supplier SA",
  counterpartyTaxId: "EL123456789",
};

describe("the same bill from the tax office and by mail", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  async function stageAndRead(orgId: string) {
    const staged = await stageSourceFile(orgId, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-1#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    return {
      id: staged.inboundDocumentId,
      outcome: await completeSourceRecord(
        orgId,
        staged.inboundDocumentId,
        read,
      ),
    };
  }

  async function state(orgId: string) {
    const rows = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    const attachments = rows.length
      ? await db()
          .select()
          .from(expenseAttachments)
          .where(eq(expenseAttachments.expenseId, rows[0].id))
      : [];
    return { rows, attachments };
  }

  it("the tax office first: the mail links to its expense and adds the file", async () => {
    const orgId = await seedOrg(db(), "tax-then-mail");
    const tax = await ingestSourceRecord(orgId, sourceRecord());
    expect(tax.kind).toBe("created");

    const { id, outcome } = await stageAndRead(orgId);
    const { rows, attachments } = await state(orgId);

    expect(rows).toHaveLength(1);
    expect(outcome).toMatchObject({
      kind: "linked",
      expenseId: rows[0].id,
    });
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({
      fileHash: sha,
      inboundDocumentId: id,
    });
    const [mailRow] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, id));
    expect(mailRow.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
  });

  it("the mail first: the tax office record links to its expense, the file stays", async () => {
    const orgId = await seedOrg(db(), "mail-then-tax");
    const { outcome } = await stageAndRead(orgId);
    expect(outcome.kind).toBe("created");

    const tax = await ingestSourceRecord(orgId, sourceRecord());
    const { rows, attachments } = await state(orgId);

    expect(rows).toHaveLength(1);
    expect(tax).toMatchObject({ kind: "linked", expenseId: rows[0].id });
    expect(attachments).toHaveLength(1);
    expect(attachments[0].fileHash).toBe(sha);
  });

  it("an incomplete reading stores the same number columns as a complete one", async () => {
    const completeOrg = await seedOrg(db(), "number-complete");
    const { id: completeId } = await stageAndRead(completeOrg);

    const incompleteOrg = await seedOrg(db(), "number-incomplete");
    const staged = await stageSourceFile(incompleteOrg, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-1#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    const saved = await saveIncompleteReading(
      incompleteOrg,
      staged.inboundDocumentId,
      { documentNumber: "TPY 0012" },
      [READ_STATE.PENDING],
    );
    expect(saved).toBe(true);

    const numbers = async (id: string) => {
      const [r] = await db()
        .select({
          documentNumber: inboundDocuments.documentNumber,
          documentNumberNormalized: inboundDocuments.documentNumberNormalized,
          bareNumber: inboundDocuments.bareNumber,
        })
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id));
      return r;
    };
    const complete = await numbers(completeId);
    expect(complete.bareNumber).toBe("TPY 0012");
    expect(await numbers(staged.inboundDocumentId)).toEqual(complete);
  });
});
