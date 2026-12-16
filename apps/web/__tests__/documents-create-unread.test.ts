import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenseAttachments,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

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
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
// This stand-in keeps its promise: one turn per organisation at a time.
vi.mock("@/lib/documents/lock", async (importOriginal) => {
  const tails = new Map<string, Promise<unknown>>();
  return {
    ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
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

import {
  createExpenseFromSourceRecord,
  describeExceptions,
  isAmountLocked,
  listExceptions,
} from "@/lib/documents";

// "Create expense" on a mail file nobody could read (AC-17, AC-19, AC-20):
// one editable expense, dated by the document, else the mail, else the fetch.

describe("documents: unread mailbox files", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let n = 0;
  const hourAgo = () => new Date(Date.now() - 2 * 3_600_000);

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "unread-a");
    otherOrgId = await seedOrg(ctx.db, "unread-b");
  });
  afterAll(async () => teardown());

  async function unread(
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
    forOrg = orgId,
  ) {
    n += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: forOrg,
        countryCode: "GR",
        kind: "invoice",
        source: "mailbox",
        externalRef: `unread-${n}`,
        fileName: `scan-${n}.pdf`,
        mimeType: "application/pdf",
        fileSize: 10,
        filePath: `${forOrg}/sources/${n}.pdf`,
        contentSha256: `sha-${n}`.padEnd(64, "0"),
        fetchedAt: hourAgo(),
        rawPayloadJson: {
          read: { state: "failed" },
          mail: { date: "2026-02-14" },
        },
        ...over,
      })
      .returning();
    return row;
  }
  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];

  it("drafts one editable expense dated by the mail, with the file attached", async () => {
    const row = await unread();
    const result = await createExpenseFromSourceRecord(orgId, row.id);
    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;

    const [expense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, result.expenseId));
    expect(expense.source).toBe("mailbox");
    expect(expense.expenseDate).toBe("2026-02-14");
    expect(Number(expense.total)).toBe(0);
    const linked = await rowOf(row.id);
    expect(linked.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(linked.linkMethod).toBe("entered");
    const files = await dbHolder.current
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, result.expenseId));
    expect(files).toHaveLength(1);
    // The amount can be typed, unlike a draft from a read record.
    expect(await isAmountLocked(orgId, { expenseId: result.expenseId })).toBe(
      false,
    );
  });

  it("uses what was read, the fetch day when the mail has no date, and the base currency when the read one is unknown", async () => {
    const row = await unread({
      counterpartyName: "Kafeneio Ltd",
      currency: "XYZ",
      rawPayloadJson: { read: { state: "incomplete" } },
    });
    const result = await createExpenseFromSourceRecord(orgId, row.id);
    if (result.kind !== "created") throw new Error("expected created");
    const [expense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, result.expenseId));
    expect(expense.expenseDate).toBe(row.fetchedAt!.toISOString().slice(0, 10));
    expect(expense.currencyCode).toBe("EUR");
    expect(expense.contactName).toBe("Kafeneio Ltd");
  });

  it("makes one expense for a double click and refuses another organisation", async () => {
    const row = await unread();
    const [a, b] = await Promise.all([
      createExpenseFromSourceRecord(orgId, row.id),
      createExpenseFromSourceRecord(orgId, row.id),
    ]);
    expect([a.kind, b.kind].sort()).toEqual(["created", "not_found"]);
    const rows = await dbHolder.current
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.inboundDocumentId, row.id));
    expect(rows).toHaveLength(1);

    const other = await unread();
    expect(await createExpenseFromSourceRecord(otherOrgId, other.id)).toEqual({
      kind: "not_found",
    });
    expect((await rowOf(other.id)).status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });

  it("refuses a file that is being read, and lists it as reading with no draft", async () => {
    const row = await unread({
      fetchedAt: new Date(),
      rawPayloadJson: { read: { state: "pending" } },
    });
    expect(await createExpenseFromSourceRecord(orgId, row.id)).toEqual({
      kind: "unsupported",
      reason: "reading",
    });
    const [view] = (
      await describeExceptions(orgId, await listExceptions(orgId))
    ).filter((r) => r.inboundDocumentId === row.id);
    expect(view.readState).toBe("reading");
    expect(view.draftBlockedBy).toBe("reading");
  });

  it("shows the read state of the other unread files, with the draft offered", async () => {
    const failed = await unread();
    const waiting = await unread({
      rawPayloadJson: { read: { state: "no_ai" } },
    });
    const lost = await unread({ rawPayloadJson: {} });
    const views = await describeExceptions(orgId, await listExceptions(orgId));
    const by = (id: string) => views.find((r) => r.inboundDocumentId === id)!;
    expect(by(failed.id)).toMatchObject({
      readState: "unreadable",
      draftBlockedBy: null,
    });
    expect(by(waiting.id)).toMatchObject({
      readState: "waiting_ai",
      draftBlockedBy: null,
    });
    // No state at all and fetched over an hour ago: the job was lost.
    expect(by(lost.id).readState).toBe("unreadable");
  });

  it("lists an unread file in the month of its mail, and in no other month", async () => {
    const row = await unread({
      rawPayloadJson: {
        read: { state: "failed" },
        mail: { date: "2031-07-03" },
      },
    });
    const ids = async (from: string, to: string) =>
      (await listExceptions(orgId, { period: { from, to } })).map(
        (r) => r.inboundDocumentId,
      );
    expect(await ids("2031-07-01", "2031-07-31")).toContain(row.id);
    expect(await ids("2031-06-01", "2031-06-30")).not.toContain(row.id);
    const listed = (
      await listExceptions(orgId, {
        period: { from: "2031-07-01", to: "2031-07-31" },
      })
    ).find((r) => r.inboundDocumentId === row.id);
    expect(listed?.date).toBe("2031-07-03");
  });

  it("falls back to the fetch day when the saved mail date is not a date", async () => {
    const row = await unread({
      rawPayloadJson: { read: { state: "failed" }, mail: { date: "soon" } },
    });
    const today = row.fetchedAt!.toISOString().slice(0, 10);
    const found = await listExceptions(orgId, {
      period: { from: today, to: today },
    });
    expect(found.map((r) => r.inboundDocumentId)).toContain(row.id);
  });

  it("still locks the amount of a draft from a read record", async () => {
    const row = await unread({
      amount: "50.00",
      issueDate: "2026-03-01",
      currency: "EUR",
      rawPayloadJson: { read: { state: "done" } },
    });
    const result = await createExpenseFromSourceRecord(orgId, row.id);
    if (result.kind !== "created") throw new Error("expected created");
    expect((await rowOf(row.id)).linkMethod).toBe("new");
    expect(await isAmountLocked(orgId, { expenseId: result.expenseId })).toBe(
      true,
    );
  });
});
