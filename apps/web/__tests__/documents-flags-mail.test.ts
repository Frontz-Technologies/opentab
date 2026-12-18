import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseAttachments,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  fillOf,
  seedExpense,
  seedOrg,
  sourceRecord,
  resolveWithShownAmounts,
} from "./helpers/documents-fixtures";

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
  resolveFlag,
  stageSourceFile,
  type ReadRecord,
} from "@/lib/documents";

// A flag on a mail file: only the tax office may overwrite amounts, and
// "duplicate" or "keep mine" attach the mail's file to the existing expense.

let n = 0;
const read = (over: Partial<ReadRecord> = {}): ReadRecord => ({
  kind: "invoice",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-03-10",
  documentNumber: null,
  counterpartyName: "Supplier SA",
  counterpartyTaxId: "EL123456789",
  ...over,
});

describe("flags on a mail file", () => {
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

  async function mailFlag(orgId: string, over: Partial<ReadRecord>) {
    n++;
    const buffer = Buffer.from(`%PDF-1.7 mail file ${n}`);
    const sha = createHash("sha256").update(buffer).digest("hex");
    const staged = await stageSourceFile(orgId, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-${n}#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    const outcome = await completeSourceRecord(
      orgId,
      staged.inboundDocumentId,
      read(over),
    );
    if (outcome.kind !== "flagged") throw new Error("expected a flag");
    return { docId: staged.inboundDocumentId, flagId: outcome.flagIds[0], sha };
  }

  async function attachments(expenseId: string) {
    return db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, expenseId));
  }

  it("never overwrites amounts from a mail file", async () => {
    const orgId = await seedOrg(db(), "fm-use-source");
    const expense = await seedExpense(db(), orgId);
    const { flagId } = await mailFlag(orgId, {
      amount: "104.00",
      documentNumber: "TPY12",
    });
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);

    expect(await resolveWithShownAmounts(db(), orgId, flagId)).toEqual({
      kind: "unsupported",
    });
    const [after] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, expense.id));
    expect(after.total).toBe("124.00");
  });

  it("still applies the total of a tax office record", async () => {
    const orgId = await seedOrg(db(), "fm-use-tax");
    const expense = await seedExpense(db(), orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ amount: "104.00" }),
    );
    if (out.kind !== "flagged") throw new Error("expected a flag");
    expect(
      await resolveWithShownAmounts(
        db(),
        orgId,
        out.flagIds[0],
        fillOf("104.00", "20.14"),
      ),
    ).toEqual({ kind: "resolved" });
    const [after] = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.id, expense.id));
    expect(after.total).toBe("104.00");
  });

  it.each([
    [
      "duplicate",
      { amount: "124.00", documentNumber: "TPY12", counterpartyTaxId: null },
    ],
    ["keep", { amount: "104.00", documentNumber: "TPY12" }],
  ] as const)(
    "%s links the mail file to the expense and attaches it once",
    async (action, over) => {
      const orgId = await seedOrg(db(), `fm-${action}`);
      const expense = await seedExpense(db(), orgId);
      const { docId, flagId, sha } = await mailFlag(orgId, over);

      const first = await resolveFlag(orgId, flagId, action);
      expect(first.kind).toMatch(/resolved|dismissed/);
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, docId));
      expect(row).toMatchObject({
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: expense.id,
      });
      const [flag] = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.id, flagId));
      expect(flag.status).not.toBe(DOCUMENT_FLAG_STATUS.OPEN);
      const files1 = await attachments(expense.id);
      expect(files1).toHaveLength(1);
      expect(files1[0].fileHash).toBe(sha);
      const [kept] = await db()
        .select()
        .from(expenses)
        .where(eq(expenses.id, expense.id));
      expect(kept.total).toBe("124.00");

      // a second click, or a second tab
      expect(await resolveFlag(orgId, flagId, action)).toEqual({
        kind: "not_found",
      });
      expect(await attachments(expense.id)).toHaveLength(1);
    },
  );

  it("never attaches the file to another organisation's expense", async () => {
    const orgId = await seedOrg(db(), "fm-own");
    const otherOrg = await seedOrg(db(), "fm-other");
    await seedExpense(db(), orgId);
    const foreign = await seedExpense(db(), otherOrg);
    const { docId, flagId } = await mailFlag(orgId, {
      amount: "124.00",
      documentNumber: "TPY12",
      counterpartyTaxId: null,
    });
    await db()
      .update(documentFlags)
      .set({ expenseId: foreign.id })
      .where(eq(documentFlags.id, flagId));

    // A foreign expense counts as none: the card can still be closed.
    expect(await resolveFlag(orgId, flagId, "dismiss")).toEqual({
      kind: "dismissed",
    });
    expect(await attachments(foreign.id)).toHaveLength(0);
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, docId));
    expect(row.matchedExpenseId).toBeNull();
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
  });

  it("links a tax office record's duplicate flag like a mail file", async () => {
    const orgId = await seedOrg(db(), "fm-tax-dup");
    await seedExpense(db(), orgId);
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ counterpartyTaxId: undefined }),
    );
    if (out.kind !== "flagged") throw new Error("expected a flag");
    await resolveFlag(orgId, out.flagIds[0], "duplicate");
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, out.inboundDocumentId));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(row.linkMethod).toBe("entered");
  });
});
