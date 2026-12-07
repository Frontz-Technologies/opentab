import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenses,
  inboundDocuments,
  mailboxAccounts,
  organisations,
} from "@opentab/db/schema";
import { resetServer, setMessages } from "./helpers/fake-imap";

// The sweep must bring back files whose settling failed, never an expense the
// user deleted. Real settling on PGlite; the queue and the model are replaced.

const { dbHolder, lookupMock, queued, files, queue } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  lookupMock: vi.fn(),
  queued: [] as string[],
  files: new Map<string, Buffer>(),
  queue: { down: false },
}));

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
  deleteSourceFile: vi.fn(async (orgId: string, key: string) => {
    if (!key.startsWith(`${orgId}/sources/`)) throw new Error("wrong org");
    if (queue.down) throw new Error("storage down");
    files.delete(key);
  }),
}));
vi.mock("@/lib/jobs", () => ({
  enqueueSourceRead: vi.fn(async (_org: string, id: string) => {
    if (queue.down) throw new Error("redis down");
    queued.push(id);
  }),
  enqueueMailboxPoll: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("imapflow", async () => {
  const m = await import("./helpers/fake-imap");
  return { ImapFlow: m.FakeImapFlow };
});
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import { processMailboxPoll, saveMailboxAccount } from "@/lib/mailbox";
import {
  completeSourceRecord,
  ignoreStagedSource,
  importNotInvoice,
  markSourceRecordsDeleted,
  NOT_INVOICE_REASON,
  stageSourceFile,
} from "@/lib/documents";

const base = {
  preset: "custom" as const,
  host: "imap.acme-books.test",
  port: 993,
  security: "tls" as const,
  username: "robot@acme-books.test",
  password: "imap-test-password",
  folder: "INBOX",
  enabled: true,
  maxAgeDays: 60,
};
const DAY = 86_400_000;

describe("mailbox sweep", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  let orgId: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = "cd".repeat(32);
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    resetServer();
    setMessages([]);
    queued.length = 0;
    queue.down = false;
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    n++;
    const [org] = await db()
      .insert(organisations)
      .values({ name: `Org ${n}`, slug: `sweep-org-${n}` })
      .returning();
    orgId = org.id;
    const saved = await saveMailboxAccount(orgId, base);
    if (saved.kind !== "ok") throw new Error("setup failed");
  });

  async function stage(text: string) {
    const out = await stageSourceFile(orgId, {
      buffer: Buffer.from(`%PDF-1.7 ${text}`),
      name: "s.pdf",
      mimeType: "application/pdf",
      externalRef: `s-${text}`,
      mailDate: "2026-03-09",
    });
    if (out.kind !== "staged") throw new Error("expected staged");
    return out.inboundDocumentId;
  }

  /** Stores a file and settles it as if the model had read it. */
  async function settle(
    text: string,
    over: Partial<Parameters<typeof completeSourceRecord>[2]> = {},
  ) {
    const id = await stage(text);
    const outcome = await completeSourceRecord(orgId, id, {
      kind: "invoice",
      amount: "124.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      documentNumber: `N-${text}`,
      counterpartyName: "Supplier SA",
      counterpartyTaxId: null,
      ...over,
    });
    return { id, outcome };
  }

  const age = () =>
    db()
      .update(inboundDocuments)
      .set({ updatedAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(inboundDocuments.orgId, orgId));

  const expenseCount = async () =>
    (await db().select().from(expenses).where(eq(expenses.orgId, orgId)))
      .length;

  const rowOf = async (id: string) =>
    (
      await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];

  /** What the user's delete does: mark the source row, then remove the row. */
  async function userDeletes(expenseId: string) {
    await db().transaction(async (tx) => {
      await markSourceRecordsDeleted(
        tx as unknown as Parameters<typeof markSourceRecordsDeleted>[0],
        orgId,
        { expenseId },
      );
      await tx.delete(expenses).where(eq(expenses.id, expenseId));
    });
  }

  describe("after settling", () => {
    it("does not bring back a draft the user deleted", async () => {
      const { id, outcome } = await settle("draft");
      expect(outcome.kind).toBe("created");
      if (outcome.kind !== "created") return;
      await userDeletes(outcome.expenseId);
      await age();
      await processMailboxPoll({ orgId });
      expect(queued).not.toContain(id);
      expect(await expenseCount()).toBe(0);
    });

    it("does not bring back a flagged file whose other expense was deleted", async () => {
      const taxId = "EL123456789";
      const first = await settle("first", { counterpartyTaxId: taxId });
      expect(first.outcome.kind).toBe("created");
      const second = await settle("second", {
        counterpartyTaxId: taxId,
        documentNumber: null,
      });
      expect(second.outcome.kind).toBe("flagged");
      if (first.outcome.kind !== "created") return;
      await userDeletes(first.outcome.expenseId);
      await age();
      await processMailboxPoll({ orgId });
      expect(queued).not.toContain(second.id);
    });

    it("does not queue a credit note again and again", async () => {
      const { id, outcome } = await settle("credit", { kind: "credit_note" });
      expect(outcome.kind).toBe("unmatched");
      await age();
      await processMailboxPoll({ orgId });
      expect(queued).not.toContain(id);
    });

    it("still queues a file that was read but whose settling never ran", async () => {
      const id = await stage("crash");
      await db()
        .update(inboundDocuments)
        .set({
          amount: "50.00",
          issueDate: "2026-03-10",
          currency: "EUR",
          counterpartyName: "Late Co",
          rawPayloadJson: { read: { state: "done" } },
        })
        .where(eq(inboundDocuments.id, id));
      await age();
      await processMailboxPoll({ orgId });
      expect(queued).toEqual([id]);
    });

    it("does not use up tries while the queue is down", async () => {
      const id = await stage("outage");
      await db()
        .update(inboundDocuments)
        .set({
          amount: "50.00",
          issueDate: "2026-03-10",
          currency: "EUR",
          counterpartyName: "Late Co",
          rawPayloadJson: { read: { state: "done" } },
        })
        .where(eq(inboundDocuments.id, id));
      queue.down = true;
      for (let i = 0; i < 8; i++) {
        await age();
        await processMailboxPoll({ orgId });
      }
      expect(queued).toEqual([]);
      queue.down = false;
      await age();
      await processMailboxPoll({ orgId });
      expect(queued).toEqual([id]);
    });
  });

  describe("files that are not invoices", () => {
    async function notInvoice(text: string, ageDays: number) {
      const id = await stage(text);
      expect(await ignoreStagedSource(orgId, id, NOT_INVOICE_REASON)).toBe(
        true,
      );
      await db()
        .update(inboundDocuments)
        .set({ fetchedAt: new Date(Date.now() - ageDays * DAY) })
        .where(eq(inboundDocuments.id, id));
      return id;
    }

    it("removes the file after 30 days and keeps the row, sha and name", async () => {
      const old = await notInvoice("old", 31);
      const young = await notInvoice("young", 29);
      const before = await rowOf(old);
      expect(files.has(before.filePath!)).toBe(true);
      await processMailboxPoll({ orgId });
      const after = await rowOf(old);
      expect(files.has(before.filePath!)).toBe(false);
      expect(after.filePath).toBeNull();
      expect(after).toMatchObject({
        contentSha256: before.contentSha256,
        fileName: before.fileName,
        externalRef: before.externalRef,
        status: before.status,
      });
      // 29 days: stays
      expect((await rowOf(young)).filePath).not.toBeNull();
    });

    it("removes old files even when the mailbox is paused", async () => {
      const id = await notInvoice("paused", 40);
      await db()
        .update(mailboxAccounts)
        .set({ enabled: false })
        .where(eq(mailboxAccounts.orgId, orgId));
      expect(await processMailboxPoll({ orgId })).toEqual({
        status: "not_configured",
      });
      expect((await rowOf(id)).filePath).toBeNull();
    });

    it("tries again when the delete fails", async () => {
      const id = await notInvoice("retry", 40);
      const path = (await rowOf(id)).filePath!;
      queue.down = true; // makes the storage double throw too
      await processMailboxPoll({ orgId });
      expect((await rowOf(id)).filePath).toBe(path);
      queue.down = false;
      await processMailboxPoll({ orgId });
      expect((await rowOf(id)).filePath).toBeNull();
    });

    it("never removes a file that Import anyway brought back", async () => {
      const id = await notInvoice("imported", 40);
      expect(await importNotInvoice(orgId, id)).toBe(true);
      const path = (await rowOf(id)).filePath!;
      await processMailboxPoll({ orgId });
      expect(files.has(path)).toBe(true);
      expect((await rowOf(id)).filePath).toBe(path);
    });

    it("never removes a file an expense attachment uses", async () => {
      const { id, outcome } = await settle("used");
      expect(outcome.kind).toBe("created");
      // an old row of another kind that shares the stored file
      const path = (await rowOf(id)).filePath!;
      const other = await notInvoice("shared", 40);
      await db()
        .update(inboundDocuments)
        .set({ filePath: path })
        .where(eq(inboundDocuments.id, other));
      await processMailboxPoll({ orgId });
      expect(files.has(path)).toBe(true);
      expect((await rowOf(other)).filePath).toBe(path);
    });

    it("never touches a file outside the row's own organisation", async () => {
      const id = await notInvoice("foreign", 40);
      const foreign = "00000000-0000-4000-8000-000000000000/sources/x.pdf";
      files.set(foreign, Buffer.from("x"));
      await db()
        .update(inboundDocuments)
        .set({ filePath: foreign })
        .where(eq(inboundDocuments.id, id));
      await processMailboxPoll({ orgId });
      expect(files.has(foreign)).toBe(true);
    });
  });
});
