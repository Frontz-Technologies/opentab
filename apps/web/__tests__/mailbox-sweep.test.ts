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
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  inboxItems,
  INBOX_ITEM_STATUS,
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

vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(async (key: string) => files.get(key)),
}));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  putObject: vi.fn(async (key: string, bytes: Buffer) => {
    files.set(key, bytes);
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

import { processMailboxPoll } from "@/lib/mailbox";
import { purchasesOf, voidedByPerson } from "./helpers/purchase-view";
import { saveMailbox } from "./helpers/mailbox-save";
import { completeSourceRecord, stageSourceFile } from "@/lib/inbox";
import { orgScope } from "./helpers/org-scope";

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
      .values(testOrg({ name: `Org ${n}`, slug: `sweep-org-${n}` }))
      .returning();
    orgId = org.id;
    const saved = await saveMailbox(dbHolder.current, orgId, base);
    if (saved.kind !== "ok") throw new Error("setup failed");
  });

  async function stage(text: string) {
    const out = await stageSourceFile(orgScope(db(), orgId), orgId, {
      buffer: Buffer.from(`%PDF-1.7 ${text}`),
      name: "s.pdf",
      mimeType: "application/pdf",
      externalRef: `s-${text}`,
      mailDate: "2026-03-09",
    });
    if (out.kind !== "staged") throw new Error("expected staged");
    return out.inboxItemId;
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
      .update(inboxItems)
      .set({ updatedAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(inboxItems.orgId, orgId));

  const billCount = async () =>
    (await purchasesOf(db(), orgId)).filter((b) => b.status !== "void").length;

  const rowOf = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

  /** A person removes the bill: it is voided and its source row closed. */
  const userDeletes = (documentId: string) =>
    voidedByPerson(db(), orgId, documentId);

  describe("after settling", () => {
    it("does not bring back a draft the user deleted", async () => {
      const { id, outcome } = await settle("draft");
      expect(outcome.kind).toBe("created");
      if (outcome.kind !== "created") return;
      await userDeletes(outcome.expenseId);
      // What keeps it from coming back is the user's delete itself: the row
      // is closed as user_deleted, so it is no longer an open file.
      expect(await rowOf(id)).toMatchObject({
        status: INBOX_ITEM_STATUS.IGNORED,
        ignoreReason: "user_deleted",
      });
      await age();
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(queued).not.toContain(id);
      expect(await billCount()).toBe(0);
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
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(queued).not.toContain(second.id);
    });

    it("does not queue a credit note again and again", async () => {
      const { id, outcome } = await settle("credit", { kind: "credit_note" });
      expect(outcome.kind).toBe("unmatched");
      await age();
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(queued).not.toContain(id);
    });

    it("still queues a file that was read but whose settling never ran", async () => {
      const id = await stage("crash");
      await db()
        .update(inboxItems)
        .set({
          amount: "50.00",
          issueDate: "2026-03-10",
          currency: "EUR",
          counterpartyName: "Late Co",
          rawPayloadJson: { read: { state: "done" } },
        })
        .where(eq(inboxItems.id, id));
      await age();
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(queued).toEqual([id]);
    });

    it("does not use up tries while the queue is down", async () => {
      const id = await stage("outage");
      await db()
        .update(inboxItems)
        .set({
          amount: "50.00",
          issueDate: "2026-03-10",
          currency: "EUR",
          counterpartyName: "Late Co",
          rawPayloadJson: { read: { state: "done" } },
        })
        .where(eq(inboxItems.id, id));
      queue.down = true;
      for (let i = 0; i < 8; i++) {
        await age();
        await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      }
      expect(queued).toEqual([]);
      queue.down = false;
      await age();
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(queued).toEqual([id]);
    });
  });
});
