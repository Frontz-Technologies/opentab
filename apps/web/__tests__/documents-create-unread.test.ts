import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { inboundDocuments, INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";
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
// One turn per organisation at a time; a nested call of the holder runs at once.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
}));

import {
  createExpenseFromSourceRecord,
  describeExceptions,
  listExceptions,
} from "@/lib/documents";

// Mail files nobody could read: what the button answers and how the to-do
// lists them. The bill is typed in the bill form (documents-bill-inbox).

describe("documents: unread mailbox files", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;
  const hourAgo = () => new Date(Date.now() - 2 * 3_600_000);

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "unread-a");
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

  it("refuses a file that is being read, and lists it as reading with no bill", async () => {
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
});
