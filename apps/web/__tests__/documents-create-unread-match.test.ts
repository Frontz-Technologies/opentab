import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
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
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

import {
  createExpenseFromSourceRecord,
  describeExceptions,
  isAmountLocked,
  listExceptions,
  resolveFlag,
} from "@/lib/documents";

// "Create expense" on a mailbox file nobody could read, when the supplier
// already has an expense with the same number.

describe("create expense from an unread file that may already be an expense", () => {
  let teardown: () => Promise<void>;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  async function unread(
    orgId: string,
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) {
    n += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mailbox",
        externalRef: `unread-match-${n}`,
        fileName: `scan-${n}.pdf`,
        mimeType: "application/pdf",
        fileSize: 10,
        filePath: `${orgId}/sources/${n}.pdf`,
        contentSha256: `sha-m${n}`.padEnd(64, "0"),
        fetchedAt: new Date(Date.now() - 2 * 3_600_000),
        counterpartyTaxId: "123456789",
        documentNumber: "77",
        documentNumberNormalized: "77",
        rawPayloadJson: { read: { state: "incomplete" } },
        ...over,
      })
      .returning();
    return row;
  }
  const expensesOf = (orgId: string) =>
    dbHolder.current.select().from(expenses).where(eq(expenses.orgId, orgId));
  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];

  it("raises a flag when the date is unreadable, and Not a duplicate then drafts a new expense", async () => {
    const orgId = await seedOrg(dbHolder.current, "unread-dup-flag");
    // Invoice 77 of last year; the supplier restarts its numbers.
    const old = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "77",
      expenseDate: "2025-01-10",
      total: "50.00",
    });
    const row = await unread(orgId);

    const first = await createExpenseFromSourceRecord(orgId, row.id);
    expect(first).toEqual({ kind: "unsupported", reason: "duplicate_found" });
    expect(await expensesOf(orgId)).toHaveLength(1);
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, row.id));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      status: DOCUMENT_FLAG_STATUS.OPEN,
      expenseId: old.id,
    });
    // A second click finds the flag: one flag, still no new expense.
    expect(await createExpenseFromSourceRecord(orgId, row.id)).toEqual({
      kind: "unsupported",
      reason: "flagged",
    });
    expect(
      await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.inboundDocumentId, row.id)),
    ).toHaveLength(1);

    // The to-do row of the flag knows the file was never read, so the page
    // opens the new draft for editing after "Not a duplicate".
    const view = (
      await describeExceptions(orgId, await listExceptions(orgId))
    ).find((r) => r.flagId === flag.id);
    expect(view?.readState).toBe("unreadable");

    const settled = await resolveFlag(orgId, flag.id, "not_duplicate");
    expect(settled.kind).toBe("created");
    expect(await expensesOf(orgId)).toHaveLength(2);
    expect((await rowOf(row.id)).status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    const [closed] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.id, flag.id),
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.RESOLVED),
        ),
      );
    expect(closed).toBeDefined();
  });

  it("links the file to the expense that already has the number, when only the total was unreadable", async () => {
    const orgId = await seedOrg(dbHolder.current, "unread-dup-link");
    const existing = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "77",
      expenseDate: "2026-03-10",
      total: "1234.00",
    });
    // The reading had the supplier, the number and the date, but the total
    // was "1,234": nothing usable was saved.
    const row = await unread(orgId, { issueDate: "2026-03-12" });

    const result = await createExpenseFromSourceRecord(orgId, row.id);

    expect(result).toEqual({ kind: "exists", expenseId: existing.id });
    expect(await expensesOf(orgId)).toHaveLength(1);
    const linked = await rowOf(row.id);
    expect(linked).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: existing.id,
    });
    const files = await dbHolder.current
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, existing.id));
    expect(files).toHaveLength(1);
    // No total was read: the link must not lock the expense's amount.
    expect(linked.linkMethod).toBe("entered");
    expect(await isAmountLocked(orgId, { expenseId: existing.id })).toBe(false);
  });

  it("makes a new expense when no expense has that supplier and number", async () => {
    const orgId = await seedOrg(dbHolder.current, "unread-no-dup");
    await seedExpense(dbHolder.current, orgId, { supplierInvoiceNumber: "12" });
    const row = await unread(orgId, { issueDate: "2026-03-12" });

    const result = await createExpenseFromSourceRecord(orgId, row.id);

    expect(result.kind).toBe("created");
    expect(await expensesOf(orgId)).toHaveLength(2);
  });
});
