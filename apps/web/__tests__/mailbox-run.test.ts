import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { UnrecoverableError } from "bullmq";
import { ZodError } from "zod";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  inboxItems,
  mailboxAccounts,
  organisations,
} from "@opentab/db/schema";
import {
  resetServer,
  server,
  setMessages,
  type FakeMessage,
} from "./helpers/fake-imap";

// End-to-end poll job test on the fake mail server and PGlite: staging, limits,
// given-up mails, and the sweep. Models and queue are mocked.

const { dbHolder, lookupMock, logs, queued, files, ai, turn } = vi.hoisted(
  () => ({
    turn: { busy: false },
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    lookupMock: vi.fn(),
    logs: [] as unknown[],
    queued: [] as string[],
    files: new Map<string, Buffer>(),
    // AI as the sweep sees it: off, on, or on with a key that cannot be decrypted.
    ai: { mode: "off" as "off" | "on" | "undecryptable" },
  }),
);

// PGlite has one connection, so the real advisory lock is not available.
import { fileOfItem } from "./helpers/documents-fixtures";
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      if (turn.busy) throw new real.OrgLockTimeoutError();
      return real.takeOrgTurn(...args);
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(async (key: string) => files.get(key)),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    (_key, bytes) => {
      const text = bytes.toString("latin1");
      // The store refuses this file: the mail is at fault.
      if (text.includes("BROKEN")) throw new ZodError([]);
      if (text.includes("STORAGE_DOWN")) throw new Error("storage down");
      files.set(_key, bytes);
    },
  ),
);
vi.mock("@/lib/jobs", () => ({
  enqueueSourceRead: vi.fn(async (_org: string, id: string) => {
    queued.push(id);
  }),
  enqueueMailboxPoll: vi.fn(),
}));
vi.mock("@/lib/logging", () => {
  const record = (msg: string, data?: unknown) => logs.push([msg, data]);
  return {
    createLogger: () => ({
      debug: record,
      info: record,
      warn: record,
      error: record,
      time: () => () => undefined,
    }),
  };
});
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("imapflow", async () => {
  const m = await import("./helpers/fake-imap");
  return { ImapFlow: m.FakeImapFlow };
});
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  isFeatureEnabled: () => ai.mode !== "off",
  getAiSettings: async () => null,
  getAiSettingsSecret: async () => {
    if (ai.mode === "undecryptable") throw new Error("bad decrypt");
    return ai.mode === "on" ? { apiKey: "k", model: "m" } : null;
  },
}));

import {
  processMailboxPoll,
  resetMailboxCursor,
  saveMailboxAccount,
} from "@/lib/mailbox";
import { saveMailbox } from "./helpers/mailbox-save";
import { forgetLookupKeys, recordLookupKeys } from "./helpers/lookup-keys";
import { stageSourceFile } from "@/lib/inbox";
import { listExceptions } from "./helpers/inbox-readers";
import { orgScope } from "./helpers/org-scope";

const HOST = "imap.acme-books.test";
const base = {
  preset: "custom" as const,
  host: HOST,
  port: 993,
  security: "tls" as const,
  username: "robot@acme-books.test",
  password: "imap-test-password",
  folder: "INBOX",
  enabled: true,
  maxAgeDays: 60,
};
const SECRET_NAME = "invoice-secret-name.pdf";

const pdf = (text: string) => Buffer.from(`%PDF-1.7 ${text}`);
const msg = (uid: number, text: string, name = SECRET_NAME): FakeMessage => ({
  uid,
  messageId: `<m${uid}@mail.test>`,
  internalDate: new Date(Date.now() - 2 * 86_400_000),
  bodyStructure: {
    type: "application/pdf",
    part: "1",
    size: 100,
    dispositionParameters: { filename: name },
  },
  parts: { "1": pdf(text) },
});

/** One mail with three PDF parts. */
function threeFiles(): FakeMessage {
  return {
    uid: 1,
    messageId: "<three@mail.test>",
    internalDate: new Date(Date.now() - 2 * 86_400_000),
    bodyStructure: {
      type: "multipart/mixed",
      childNodes: ["1", "2", "3"].map((part) => ({
        type: "application/pdf",
        part,
        size: 100,
        dispositionParameters: { filename: `f${part}.pdf` },
      })),
    },
    parts: { "1": pdf("a"), "2": pdf("b"), "3": pdf("c") },
  };
}

describe("mailbox poll job", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  let orgId: string;
  const db = () => dbHolder.current;

  const rows = () =>
    db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
  async function counts() {
    const [acct] = await db()
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    const [row] = await db()
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, orgId),
          eq(connectorSyncStates.connector, `mailbox:${acct.id}`),
        ),
      );
    return row.lastCountsJson as Record<string, unknown> & {
      givenUp?: { uid: number }[];
    };
  }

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
    turn.busy = false;
    logs.length = 0;
    queued.length = 0;
    ai.mode = "off";
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    n++;
    const [org] = await db()
      .insert(organisations)
      .values(testOrg({ name: `Org ${n}`, slug: `run-org-${n}` }))
      .returning();
    orgId = org.id;
    const saved = await saveMailbox(dbHolder.current, orgId, base);
    if (saved.kind !== "ok") throw new Error("setup failed");
  });

  it("leaves a mail for the next run, with no error, while the turn is busy", async () => {
    setMessages([msg(1, "one")]);
    turn.busy = true;
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    const [row] = await db()
      .select()
      .from(connectorSyncStates)
      .where(eq(connectorSyncStates.orgId, orgId));
    expect(row.lastError).toBeNull();
    expect(row.cursorJson).not.toMatchObject({ lastUid: 1 });
    expect(queued).toEqual([]);

    turn.busy = false;
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(queued).toHaveLength(1);
  });

  it("looks the mail host up with the organisation's key", async () => {
    setMessages([msg(1, "one")]);
    const keys = recordLookupKeys();
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    forgetLookupKeys();
    expect(keys).toEqual([orgId]);
  });

  it("goes on for other organisations while one organisation's host name lookup never answers", async () => {
    const prev = process.env.UV_THREADPOOL_SIZE;
    let endStuck: () => void = () => {};
    let stuckRun: Promise<unknown> = Promise.resolve();
    try {
      // The limiter reads the thread count when it is first used.
      process.env.UV_THREADPOOL_SIZE = "16";
      forgetLookupKeys();

      const [other] = await db()
        .insert(organisations)
        .values(testOrg({ name: `Org ${n} other`, slug: `run-org-other-${n}` }))
        .returning();
      const saved = await saveMailbox(dbHolder.current, other.id, {
        ...base,
        host: "other.acme-books.test",
      });
      if (saved.kind !== "ok") throw new Error("setup failed");

      const answer = [{ address: "93.184.216.34", family: 4 }];
      lookupMock.mockImplementation((host: string) =>
        host === HOST
          ? new Promise((resolve) => {
              endStuck = () => resolve(answer);
            })
          : Promise.resolve(answer),
      );

      setMessages([msg(1, "one")]);
      stuckRun = processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(
        await processMailboxPoll({ orgId: other.id }, orgScope(db(), other.id)),
      ).toEqual({
        status: "ok",
      });
      const otherRows = await db()
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.orgId, other.id));
      expect(otherRows).toHaveLength(1);
    } finally {
      endStuck();
      await stuckRun;
      if (prev === undefined) delete process.env.UV_THREADPOOL_SIZE;
      else process.env.UV_THREADPOOL_SIZE = prev;
      forgetLookupKeys();
    }
  });

  it("stores one unread file per new PDF, queues one read, and finds nothing the second time", async () => {
    setMessages([msg(1, "one")]);
    expect(await processMailboxPoll({ orgId }, orgScope(db(), orgId))).toEqual({
      status: "ok",
    });
    const [row] = await rows();
    expect(row).toMatchObject({
      source: "mailbox" as const,
      amount: null,
    });
    expect((await fileOfItem(dbHolder.current, row)).originalName).toBe(
      "invoice-secret-name.pdf",
    );
    expect(row.externalRef).toMatch(/^[0-9a-f]{32}#[0-9a-f]{64}$/);
    expect(queued).toEqual([row.id]);

    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(1);

    // The same bytes in another mail are known, not stored again.
    setMessages([msg(1, "one"), msg(2, "one")]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(1);
    expect(await counts()).toMatchObject({ known: 1, received: 0 });
  });

  it("logs counts and codes only: no file name, Message-ID or host", async () => {
    setMessages([msg(1, "logged")]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    const text = JSON.stringify(logs);
    expect(text).not.toContain("invoice-secret-name");
    expect(text).not.toContain("m1@mail.test");
    expect(text).not.toContain(HOST);
    expect(text).not.toContain("imap-test-password");
    expect(logs.length).toBeGreaterThan(0);
  });

  it("stops at 20 new files in a run, keeps the cursor, and the next run continues", async () => {
    setMessages(Array.from({ length: 25 }, (_, i) => msg(i + 1, `file ${i}`)));
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(20);
    expect(await counts()).toMatchObject({
      pausedBy: "run_limit",
      received: 20,
    });
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(25);
    expect(await counts()).not.toHaveProperty("pausedBy");
  });

  const multi = (uid: number, count: number, tag: string): FakeMessage => ({
    uid,
    messageId: `<m${uid}@mail.test>`,
    internalDate: new Date(Date.now() - 2 * 86_400_000),
    bodyStructure: {
      type: "multipart/mixed",
      childNodes: Array.from({ length: count }, (_, i) => ({
        type: "application/pdf",
        part: String(i + 1),
        size: 100,
        disposition: "attachment",
        dispositionParameters: { filename: `f${i}.pdf` },
      })),
    } as FakeMessage["bodyStructure"],
    parts: Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        String(i + 1),
        pdf(`${tag} ${i}`),
      ]),
    ),
  });

  it("counts the limit per new file: 19 stored plus a mail of 10 stores one more, and the rest comes later", async () => {
    setMessages([
      ...Array.from({ length: 19 }, (_, i) => msg(i + 1, `single ${i}`)),
      multi(20, 10, "big"),
    ]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(20);
    expect(await counts()).toMatchObject({ pausedBy: "run_limit" });
    // The next run reads the same mail again: nothing lost, nothing twice.
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    const all = await rows();
    expect(all).toHaveLength(29);
    expect(new Set(all.map((r) => r.externalRef)).size).toBe(29);
    // The mail was not given up: a stop is no failure.
    expect(await counts()).not.toHaveProperty("givenUp");
  });

  it("counts the day limit per new file too", async () => {
    await db()
      .insert(inboxItems)
      .values(
        Array.from({ length: 99 }, (_, i) => ({
          direction: "purchase" as const,
          orgId,
          kind: "bill" as const,
          source: "mailbox" as const,
          externalRef: `old-${i}`,
          fetchedAt: new Date(),
        })),
      );
    setMessages([multi(1, 5, "day")]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(100);
    expect(await counts()).toMatchObject({ pausedBy: "day_limit" });
  });

  it("stops in the middle of a batch when the mailbox is paused", async () => {
    setMessages([msg(1, "a"), msg(2, "b"), msg(3, "c")]);
    const { enqueueSourceRead } = await import("@/lib/jobs");
    vi.mocked(enqueueSourceRead).mockImplementationOnce(async (_o, id) => {
      queued.push(id);
      await db()
        .update(mailboxAccounts)
        .set({ enabled: false })
        .where(eq(mailboxAccounts.orgId, orgId));
      return { id };
    });
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(1);
  });

  it("stops in the middle of one mail when the mailbox was disconnected and replaced", async () => {
    // One mail with three files: only the check before each file can stop it.
    const three: FakeMessage = {
      uid: 1,
      messageId: "<three@mail.test>",
      internalDate: new Date(Date.now() - 2 * 86_400_000),
      bodyStructure: {
        type: "multipart/mixed",
        childNodes: ["1", "2", "3"].map((part) => ({
          type: "application/pdf",
          part,
          size: 100,
          dispositionParameters: { filename: `f${part}.pdf` },
        })),
      },
      parts: { "1": pdf("a"), "2": pdf("b"), "3": pdf("c") },
    };
    setMessages([three]);
    const { enqueueSourceRead } = await import("@/lib/jobs");
    vi.mocked(enqueueSourceRead).mockImplementationOnce(async (_o, id) => {
      queued.push(id);
      await db()
        .delete(mailboxAccounts)
        .where(eq(mailboxAccounts.orgId, orgId));
      await saveMailbox(dbHolder.current, orgId, base);
      return { id };
    });
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(1);
  });

  it("stops in the middle of one mail when the folder or the server login changed", async () => {
    for (const change of [
      { folder: "Other" },
      { username: "other@acme.test" },
    ]) {
      await db()
        .delete(mailboxAccounts)
        .where(eq(mailboxAccounts.orgId, orgId));
      await db().delete(inboxItems).where(eq(inboxItems.orgId, orgId));
      await saveMailbox(dbHolder.current, orgId, base);
      setMessages([threeFiles()]);
      const { enqueueSourceRead } = await import("@/lib/jobs");
      vi.mocked(enqueueSourceRead).mockImplementationOnce(async (_o, id) => {
        queued.push(id);
        await db()
          .update(mailboxAccounts)
          .set(change)
          .where(eq(mailboxAccounts.orgId, orgId));
        return { id };
      });
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(await rows()).toHaveLength(1);
    }
  });

  it("writes nothing when the run stopped because the login was changed", async () => {
    setMessages([threeFiles()]);
    const { enqueueSourceRead } = await import("@/lib/jobs");
    vi.mocked(enqueueSourceRead).mockImplementationOnce(async (_o, id) => {
      queued.push(id);
      // A real save: a new login deletes the sync row of the old one.
      await saveMailbox(dbHolder.current, orgId, {
        ...base,
        username: "other@acme-books.test",
        password: "other-test-password",
      });
      return { id };
    });
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    const [acct] = await db()
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    const sync = await db()
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, orgId),
          eq(connectorSyncStates.connector, `mailbox:${acct.id}`),
        ),
      );
    expect(sync).toHaveLength(0);
  });

  it("writes no error about the old login when a run fails after the login was changed", async () => {
    setMessages([msg(1, "a")]);
    lookupMock.mockImplementationOnce(async () => {
      // No host check here: this runs inside the poll's own name lookup, which
      // holds the organisation's share of lookups.
      await saveMailboxAccount(
        orgId,
        {
          ...base,
          username: "other@acme-books.test",
          password: "other-test-password",
        } as Parameters<typeof saveMailboxAccount>[1],
        dbHolder.current,
        "public",
      );
      throw new Error("dns down");
    });
    expect(
      (await processMailboxPoll({ orgId }, orgScope(db(), orgId))).status,
    ).not.toBe("ok");
    const [acct] = await db()
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    const sync = await db()
      .select()
      .from(connectorSyncStates)
      .where(eq(connectorSyncStates.connector, `mailbox:${acct.id}`));
    expect(sync).toHaveLength(0);
  });

  it("lists the skipped files of a mail cut by the run limit once, when the mail is read again", async () => {
    const withZip = multi(20, 3, "cut");
    withZip.parts = { ...withZip.parts, "1": Buffer.from("PK zip") };
    setMessages([
      ...Array.from({ length: 19 }, (_, i) => msg(i + 1, `single ${i}`)),
      withZip,
    ]);
    const names = async () =>
      ((await counts()).recentSkipped as { name: string }[]).map((i) => i.name);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await counts()).toMatchObject({ pausedBy: "run_limit" });
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await names()).toEqual(["f0.pdf"]);
  });

  it("never gives up a good mail because storage is down", async () => {
    setMessages([msg(1, "STORAGE_DOWN"), msg(2, "fine")]);
    for (let i = 0; i < 5; i++)
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await counts()).not.toHaveProperty("givenUp");
    // Storage is back: the same mail is read and stored.
    setMessages([msg(1, "fine again"), msg(2, "fine")]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await counts()).toMatchObject({ received: 2 });
  });

  it("keeps a given-up mail only in the given-up list, not in the skipped files", async () => {
    setMessages([msg(1, "BROKEN"), msg(2, "fine")]);
    for (let i = 0; i < 3; i++)
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    const saved = await counts();
    expect(saved.givenUp).toMatchObject([{ uid: 1 }]);
    expect(saved.recentSkipped).toEqual([]);
    expect(saved).toMatchObject({ skipped: 1 });
  });

  it("keeps the skipped files of earlier runs in the list, and drops them on reset", async () => {
    const zip = (uid: number): FakeMessage => ({
      ...msg(uid, "x", `skip-${uid}.pdf`),
      parts: { "1": Buffer.from(`PK ${uid}`) },
    });
    setMessages([zip(1)]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    setMessages([zip(1), zip(2)]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    const recent = (await counts()).recentSkipped as { name: string }[];
    expect(recent.map((i) => i.name)).toEqual(["skip-1.pdf", "skip-2.pdf"]);
    await resetMailboxCursor(orgId, db());
    expect((await counts()).recentSkipped).toEqual([]);
  });

  it("stores the other files of a mail while one file always fails", async () => {
    const mixed = threeFiles();
    mixed.parts = { "1": pdf("a"), "2": pdf("BROKEN"), "3": pdf("c") };
    setMessages([mixed]);
    expect(await processMailboxPoll({ orgId }, orgScope(db(), orgId))).toEqual({
      status: "handler_failed",
    });
    expect(await rows()).toHaveLength(2);
  });

  it("stops before the first mail when 100 files came in the last 24 hours", async () => {
    await db()
      .insert(inboxItems)
      .values(
        Array.from({ length: 100 }, (_, i) => ({
          direction: "purchase" as const,
          orgId,
          kind: "bill" as const,
          source: "mailbox" as const,
          externalRef: `old-${i}`,
          fetchedAt: new Date(),
        })),
      );
    setMessages([msg(1, "late")]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(await rows()).toHaveLength(100);
    expect(await counts()).toMatchObject({ pausedBy: "day_limit" });
  });

  it("treats a connection that dropped during a download as a connection error, not as a file of a bad type", async () => {
    setMessages([msg(1, "a")]);
    server.dropOnDownload = true;
    expect(await processMailboxPoll({ orgId }, orgScope(db(), orgId))).toEqual({
      status: "connect_failed",
    });
    expect(await rows()).toHaveLength(0);
    expect(await counts()).not.toHaveProperty("skippedByReason.bad_type");
    // The mail kept its place: the next run, with the connection back, reads it.
    server.dropOnDownload = false;
    expect(await processMailboxPoll({ orgId }, orgScope(db(), orgId))).toEqual({
      status: "ok",
    });
    expect(await rows()).toHaveLength(1);
  });

  it("keeps a mail given up after three runs in the saved list, and drops it on reset", async () => {
    setMessages([msg(1, "BROKEN"), msg(2, "fine")]);
    for (let i = 0; i < 3; i++)
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect((await counts()).givenUp).toMatchObject([
      { uid: 1, name: SECRET_NAME },
    ]);
    // A later run with other mail does not forget it.
    setMessages([msg(1, "BROKEN"), msg(2, "fine"), msg(3, "newer")]);
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect((await counts()).givenUp).toMatchObject([{ uid: 1 }]);
    await resetMailboxCursor(orgId, db());
    expect(await counts()).not.toHaveProperty("givenUp");
  });

  it("dates a given-up mail by the company's day", async () => {
    await db()
      .update(organisations)
      .set({ countryCode: "GR" })
      .where(eq(organisations.id, orgId));
    // 00:30 on the next day in Greece.
    setMessages([
      { ...msg(1, "BROKEN"), internalDate: new Date("2026-12-31T22:30:00Z") },
    ]);
    for (let i = 0; i < 3; i++)
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect((await counts()).givenUp).toMatchObject([{ date: "2027-01-01" }]);
  });

  it("queues stored files that wait, but not fresh ones, and nothing when the mailbox is off", async () => {
    setMessages([]);
    const stage = async (text: string) => {
      const out = await stageSourceFile(orgScope(db(), orgId), orgId, {
        buffer: pdf(text),
        name: "w.pdf",
        mimeType: "application/pdf",
        externalRef: `w-${text}`,
        mailDate: "2026-03-09",
      });
      if (out.kind !== "staged") throw new Error("expected staged");
      return out.inboxItemId;
    };
    const stale = await stage("stale");
    await stage("fresh");
    await db()
      .update(inboxItems)
      .set({ updatedAt: new Date(Date.now() - 20 * 60_000) })
      .where(eq(inboxItems.id, stale));
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(queued).toEqual([stale]);

    // A file waiting for AI is not queued while AI is off.
    queued.length = 0;
    await db()
      .update(inboxItems)
      .set({
        rawPayloadJson: { read: { state: "no_ai" } },
        updatedAt: new Date(Date.now() - 20 * 60_000),
      })
      .where(eq(inboxItems.id, stale));
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(queued).toEqual([]);

    await db()
      .update(mailboxAccounts)
      .set({ enabled: false })
      .where(eq(mailboxAccounts.orgId, orgId));
    expect(await processMailboxPoll({ orgId }, orgScope(db(), orgId))).toEqual({
      status: "not_configured",
    });
    expect(queued).toEqual([]);
  });

  describe("files that wait for a resumed mailbox or for AI", () => {
    const stageWaiting = async (
      text: string,
      state: string,
      ageMin: number,
    ) => {
      const out = await stageSourceFile(orgScope(db(), orgId), orgId, {
        buffer: pdf(text),
        name: "w.pdf",
        mimeType: "application/pdf",
        externalRef: `w-${text}`,
        mailDate: "2026-03-09",
      });
      if (out.kind !== "staged") throw new Error("expected staged");
      await db()
        .update(inboxItems)
        .set({
          rawPayloadJson: { read: { state } },
          updatedAt: new Date(Date.now() - ageMin * 60_000),
        })
        .where(eq(inboxItems.id, out.inboxItemId));
      return out.inboxItemId;
    };

    it("queues a stopped file at once, but a pending one only after the wait", async () => {
      setMessages([]);
      const stopped = await stageWaiting("stopped", "stopped", 1);
      await stageWaiting("fresh", "pending", 1);
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(queued).toEqual([stopped]);
    });

    it("treats a key that cannot be decrypted as AI off: no error, no waiting-for-AI file queued", async () => {
      setMessages([]);
      ai.mode = "undecryptable";
      const lost = await stageWaiting("lost", "pending", 20);
      await stageWaiting("noai", "no_ai", 20);
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
      expect(queued).toEqual([lost]);
    });
  });

  it("queues a file that was read but never settled, with a pause and a limit, and keeps it listed", async () => {
    setMessages([]);
    const stuck = async (text: string) => {
      const out = await stageSourceFile(orgScope(db(), orgId), orgId, {
        buffer: pdf(text),
        name: "s.pdf",
        mimeType: "application/pdf",
        externalRef: `s-${text}`,
        mailDate: "2026-03-09",
      });
      if (out.kind !== "staged") throw new Error("expected staged");
      await db()
        .update(inboxItems)
        .set({
          amount: "50.00",
          issueDate: "2026-03-10",
          currency: "EUR",
          counterpartyName: "Late Co",
          rawPayloadJson: { read: { state: "done" } },
          updatedAt: new Date(Date.now() - 20 * 60_000),
        })
        .where(eq(inboxItems.id, out.inboxItemId));
      return out.inboxItemId;
    };
    const age = (id: string) =>
      db()
        .update(inboxItems)
        .set({ updatedAt: new Date(Date.now() - 20 * 60_000) })
        .where(eq(inboxItems.id, id));
    const id = await stuck("stuck");
    const flagged = await stuck("flagged");
    await db().insert(documentFlags).values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      inboxItemId: flagged,
    });

    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(queued).toEqual([id]);
    // A pause between tries: the next run, a minute later, leaves it alone.
    await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    expect(queued).toEqual([id]);
    // A limit: after five tries in all, the sweep stops.
    for (let i = 0; i < 6; i++) {
      await age(id);
      await processMailboxPoll({ orgId }, orgScope(db(), orgId));
    }
    expect(queued).toEqual([id, id, id, id, id]);
    // Still a to-do the user sees.
    const listed = await listExceptions(orgId);
    expect(
      listed.filter((r) => r.inboxItemId === id).map((r) => r.kind),
    ).toEqual(["unprocessed_source_record"]);
  });

  it("ends quietly with a code on a refused login, and rejects a bad payload", async () => {
    server.connectError = Object.assign(new Error("no"), {
      authenticationFailed: true,
    });
    expect(await processMailboxPoll({ orgId }, orgScope(db(), orgId))).toEqual({
      status: "auth_failed",
    });
    await expect(
      processMailboxPoll({ orgId: "x" }, orgScope(db(), "x")),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
