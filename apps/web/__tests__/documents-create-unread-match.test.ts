import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documentAttachments,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedOrg, seedFile } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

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
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

import { isAmountLocked, saveBillForInboxItem } from "@/lib/inbox";
import { describeExceptions, listExceptions } from "./helpers/inbox-readers";
import { createBillFromRecord, resolveFlag } from "./helpers/inbox-writers";

// "Create expense" on a mailbox file nobody could read, when the supplier
// already has a bill with the same number.

describe("create expense from an unread file that may already be a bill", () => {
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
    over: Partial<typeof inboxItems.$inferInsert> = {},
  ) {
    n += 1;
    const [row] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId,
        kind: "bill",
        source: "mailbox",
        externalRef: `unread-match-${n}`,
        fileId: (
          await seedFile(dbHolder.current, orgId, {
            originalName: `scan-${n}.pdf`,
            sha256: String(n).padStart(64, "b"),
          })
        ).id,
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
  const billsOf = (orgId: string) => purchasesOf(dbHolder.current, orgId);
  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, id))
    )[0];

  it("raises a flag when the date is unreadable; Not a duplicate books nothing, the form does", async () => {
    const orgId = await seedOrg(dbHolder.current, "unread-dup-flag");
    // Invoice 77 of last year; the supplier restarts its numbers.
    const old = await seedBill(dbHolder.current, orgId, {
      supplierInvoiceNumber: "77",
      expenseDate: "2025-01-10",
      total: "50.00",
    });
    const row = await unread(orgId);

    const first = await createBillFromRecord(orgId, row.id);
    expect(first).toEqual({ kind: "unsupported", reason: "duplicate_found" });
    expect(await billsOf(orgId)).toHaveLength(1);
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, row.id));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      status: DOCUMENT_FLAG_STATUS.OPEN,
      documentId: old.id,
    });
    // A second click finds the flag: one flag, still no new bill.
    expect(await createBillFromRecord(orgId, row.id)).toEqual({
      kind: "unsupported",
      reason: "flagged",
    });
    expect(
      await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.inboxItemId, row.id)),
    ).toHaveLength(1);

    // The to-do row of the flag knows the file was never read.
    const view = (
      await describeExceptions(orgId, await listExceptions(orgId))
    ).find((r) => r.flagId === flag.id);
    expect(view?.readState).toBe("unreadable");

    // Nobody read an amount: "Not a duplicate" books nothing and leaves the card.
    expect(await resolveFlag(orgId, flag.id, "not_duplicate")).toEqual({
      kind: "unsupported",
      reason: "incomplete",
    });
    expect(await billsOf(orgId)).toHaveLength(1);

    // The person types the bill; the item and its card are settled with it.
    const saved = await saveBillForInboxItem(dbHolder.current, orgId, row.id, {
      attemptId: "typed-1",
      total: "62.00",
      isNew: true,
      document: {
        orgId,
        kind: "bill",
        origin: "mailbox",
        counterpartyName: "Supplier SA",
        counterpartyTaxId: "123456789",
        number: "77",
        issueDate: "2026-03-12",
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [
            { name: "Item", quantity: "1", unitPrice: "62.00", taxes: [] },
          ],
        },
      },
    });
    expect(saved.kind).toBe("saved");
    expect(await billsOf(orgId)).toHaveLength(2);
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.MATCHED);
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

  it("links the file to the bill that already has the number, when only the total was unreadable", async () => {
    const orgId = await seedOrg(dbHolder.current, "unread-dup-link");
    const existing = await seedBill(dbHolder.current, orgId, {
      supplierInvoiceNumber: "77",
      expenseDate: "2026-03-10",
      total: "1234.00",
    });
    // The reading had the supplier, the number and the date, but the total
    // was "1,234": nothing usable was saved.
    const row = await unread(orgId, { issueDate: "2026-03-12" });

    const result = await createBillFromRecord(orgId, row.id);

    expect(result).toEqual({ kind: "exists", expenseId: existing.id });
    expect(await billsOf(orgId)).toHaveLength(1);
    const linked = await rowOf(row.id);
    expect(linked).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: existing.id,
    });
    const files = await dbHolder.current
      .select()
      .from(documentAttachments)
      .where(eq(documentAttachments.documentId, existing.id));
    expect(files).toHaveLength(1);
    // No total was read: the link must not lock the bill's amount.
    expect(linked.linkMethod).toBe("entered");
    expect(await isAmountLocked(orgId, existing.id, dbHolder.current)).toBe(
      false,
    );
  });

  it("books nothing when no bill has that supplier and number", async () => {
    const orgId = await seedOrg(dbHolder.current, "unread-no-dup");
    await seedBill(dbHolder.current, orgId, { supplierInvoiceNumber: "12" });
    const row = await unread(orgId, { issueDate: "2026-03-12" });

    const result = await createBillFromRecord(orgId, row.id);

    expect(result).toEqual({ kind: "unsupported", reason: "incomplete" });
    expect(await billsOf(orgId)).toHaveLength(1);
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });
});
