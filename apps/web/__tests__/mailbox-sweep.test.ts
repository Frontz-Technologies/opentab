import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { systemRoleDb } from "./helpers/system-role-db";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  mailboxAccounts,
  organisations,
} from "@opentab/db/schema";
import { resetServer, setMessages } from "./helpers/fake-imap";
import { tickContext } from "./helpers/mailbox-tick-context";

// The sweep must bring back files whose settling failed, never an expense the
// user deleted. Real settling on PGlite; the queue and the model are replaced.

const { dbHolder, lookupMock, queued, files, queue, storage } = vi.hoisted(
  () => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    lookupMock: vi.fn(),
    queued: [] as string[],
    files: new Map<string, Buffer>(),
    queue: { down: false },
    storage: {
      failAll: false,
      failKeys: new Set<string>(),
      beforeDelete: null as null | ((key: string) => Promise<void>),
    },
  }),
);

vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", async (importOriginal) => ({
  storeSourceFile: vi.fn(
    async (orgId: string, sha256: string, buffer: Buffer, name: string) => {
      const key = `${orgId}/sources/${sha256}.${name.split(".").pop()}`;
      files.set(key, buffer);
      return key;
    },
  ),
  getFile: vi.fn(async (key: string) => files.get(key)),
  // The real function runs, so its own folder check is what the tests see.
  deleteSourceFile: vi.fn(async (orgId: string, key: string) => {
    const real =
      await importOriginal<typeof import("@/lib/expenses/file-storage")>();
    await real.deleteSourceFile(orgId, key);
    await storage.beforeDelete?.(key);
    if (storage.failAll || storage.failKeys.has(key)) {
      throw new Error("storage down");
    }
    files.delete(key);
  }),
}));
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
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

import {
  processMailboxPoll,
  processMailboxTick,
  removeExpiredNotInvoiceFiles,
} from "@/lib/mailbox";
import { saveMailbox } from "./helpers/mailbox-save";
import {
  completeSourceRecord,
  ignoreStagedSource,
  importNotInvoice,
  listNotInvoiceSources,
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
    storage.failAll = false;
    storage.failKeys.clear();
    storage.beforeDelete = null;
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    n++;
    const [org] = await db()
      .insert(organisations)
      .values({ name: `Org ${n}`, slug: `sweep-org-${n}` })
      .returning();
    orgId = org.id;
    const saved = await saveMailbox(dbHolder.current, orgId, base);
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
      // What keeps it from coming back is the user's delete itself: the row
      // is closed as user_deleted, so it is no longer an open file.
      expect(await rowOf(id)).toMatchObject({
        status: INBOUND_DOCUMENT_STATUS.IGNORED,
        ignoreReason: "user_deleted",
      });
      await age();
      await processMailboxPoll({ orgId });
      expect(queued).not.toContain(id);
      expect(await expenseCount()).toBe(0);
    });

    it("does not bring back a flagged file whose other expense was deleted", async () => {
      const taxId = "EL123456789";
      const first = await settle("first", { counterpartyTaxId: taxId });
      expect(first.outcome.kind).toBe("created");
      // Same number and amount, no tax ID: a possible duplicate.
      const second = await settle("second", {
        counterpartyTaxId: null,
        documentNumber: "N-first",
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
    const ago = (days: number) => new Date(Date.now() - days * DAY);

    /** Judged not an invoice `verdictDays` ago, arrived `arrivedDays` ago. */
    async function notInvoice(
      text: string,
      verdictDays: number,
      arrivedDays = verdictDays,
    ) {
      const id = await stage(text);
      expect(await ignoreStagedSource(orgId, id, NOT_INVOICE_REASON)).toBe(
        true,
      );
      await db()
        .update(inboundDocuments)
        .set({ fetchedAt: ago(arrivedDays), updatedAt: ago(verdictDays) })
        .where(eq(inboundDocuments.id, id));
      return id;
    }

    it("removes the file 30 days after the verdict and keeps the row, sha and name", async () => {
      const old = await notInvoice("old", 31);
      const young = await notInvoice("young", 29);
      const before = await rowOf(old);
      expect(files.has(before.filePath!)).toBe(true);
      await removeExpiredNotInvoiceFiles();
      const after = await rowOf(old);
      expect(files.has(before.filePath!)).toBe(false);
      expect(after.filePath).toBeNull();
      expect(after).toMatchObject({
        contentSha256: before.contentSha256,
        fileName: before.fileName,
        externalRef: before.externalRef,
        status: before.status,
      });
      expect((await rowOf(young)).filePath).not.toBeNull();
    });

    it("counts from the verdict, not from the arrival", async () => {
      // Arrived two months ago, waited for AI, judged yesterday.
      const id = await notInvoice("late verdict", 1, 60);
      await removeExpiredNotInvoiceFiles();
      expect((await rowOf(id)).filePath).not.toBeNull();
    });

    it("removes old files when the tick runs, for a paused mailbox and for a disconnected one", async () => {
      const paused = await notInvoice("paused", 40);
      await db()
        .update(mailboxAccounts)
        .set({ enabled: false })
        .where(eq(mailboxAccounts.orgId, orgId));
      await processMailboxTick(tickContext(dbHolder.current));
      expect((await rowOf(paused)).filePath).toBeNull();

      const disconnected = await notInvoice("disconnected", 40);
      await db()
        .delete(mailboxAccounts)
        .where(eq(mailboxAccounts.orgId, orgId));
      await processMailboxTick(tickContext(dbHolder.current));
      expect((await rowOf(disconnected)).filePath).toBeNull();
    });

    it("puts the path back when the delete fails, keeps the verdict date, and tries again", async () => {
      const id = await notInvoice("retry", 40);
      const { filePath, updatedAt } = await rowOf(id);
      storage.failAll = true;
      expect(await removeExpiredNotInvoiceFiles()).toBe(0);
      const failed = await rowOf(id);
      expect(failed.filePath).toBe(filePath);
      expect(failed.updatedAt).toEqual(updatedAt);
      storage.failAll = false;
      expect(await removeExpiredNotInvoiceFiles()).toBe(1);
      expect((await rowOf(id)).filePath).toBeNull();
    });

    it("takes one file at a time: the others keep their path until their turn", async () => {
      const ids = [
        await notInvoice("one", 50),
        await notInvoice("two", 45),
        await notInvoice("three", 40),
      ];
      const stillStored: number[] = [];
      storage.beforeDelete = async () => {
        const rows = await db()
          .select({ filePath: inboundDocuments.filePath })
          .from(inboundDocuments)
          .where(eq(inboundDocuments.orgId, orgId));
        stillStored.push(rows.filter((r) => r.filePath !== null).length);
      };
      try {
        expect(await removeExpiredNotInvoiceFiles()).toBe(3);
      } finally {
        storage.beforeDelete = null;
      }
      // A batch claim would show 0 at every delete.
      expect(stillStored).toEqual([2, 1, 0]);
      for (const id of ids) expect((await rowOf(id)).filePath).toBeNull();
    });

    it("skips a file that cannot be removed and still removes the rest", async () => {
      const bad = await notInvoice("bad", 50);
      const good = await notInvoice("good", 40);
      const badPath = (await rowOf(bad)).filePath!;
      storage.failKeys.add(badPath);
      try {
        expect(await removeExpiredNotInvoiceFiles()).toBe(1);
      } finally {
        storage.failKeys.clear();
      }
      expect((await rowOf(good)).filePath).toBeNull();
      expect((await rowOf(bad)).filePath).toBe(badPath);
    });

    it("never removes a file that Import anyway brought back", async () => {
      const id = await notInvoice("imported", 40);
      expect(await importNotInvoice(orgId, id)).toBe(true);
      const path = (await rowOf(id)).filePath!;
      await removeExpiredNotInvoiceFiles();
      expect(files.has(path)).toBe(true);
      expect((await rowOf(id)).filePath).toBe(path);
    });

    it("leaves nothing to import or list once the file is gone", async () => {
      const id = await notInvoice("gone", 40);
      expect((await listNotInvoiceSources(orgId)).map((r) => r.id)).toContain(
        id,
      );
      await removeExpiredNotInvoiceFiles();
      expect(await importNotInvoice(orgId, id)).toBe(false);
      expect((await rowOf(id)).status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
      expect(
        (await listNotInvoiceSources(orgId)).map((r) => r.id),
      ).not.toContain(id);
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
      await removeExpiredNotInvoiceFiles();
      expect(files.has(path)).toBe(true);
      expect((await rowOf(other)).filePath).toBe(path);
    });

    it("never deletes a file outside the row's own organisation", async () => {
      const id = await notInvoice("foreign", 40);
      const foreign = "00000000-0000-4000-8000-000000000000/sources/x.pdf";
      files.set(foreign, Buffer.from("x"));
      await db()
        .update(inboundDocuments)
        .set({ filePath: foreign })
        .where(eq(inboundDocuments.id, id));
      // The real folder check refuses; the path is put back, the file stays.
      expect(await removeExpiredNotInvoiceFiles()).toBe(0);
      expect(files.has(foreign)).toBe(true);
      expect((await rowOf(id)).filePath).toBe(foreign);
    });
  });
});
