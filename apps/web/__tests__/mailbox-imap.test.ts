import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  organisations,
  mailboxAccounts,
  connectorSyncStates,
} from "@opentab/db/schema";
import {
  resetServer,
  server,
  setMessages,
  type FakeMessage,
} from "./helpers/fake-imap";

// AC-7, AC-8, AC-14 to AC-17: connection test and poll against a client double.

const { dbHolder, lookupMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  lookupMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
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
vi.mock("imapflow", async () => {
  const m = await import("./helpers/fake-imap");
  return { ImapFlow: m.FakeImapFlow };
});
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import {
  setMailboxAccountEnabled,
  testMailboxConnection,
  pollMailbox,
  OwnSideFault,
  type MailboxMessage,
} from "@/lib/mailbox";
import { saveMailbox } from "./helpers/mailbox-save";
import { orgScope } from "./helpers/org-scope";

const PASSWORD = "imap-test-password";
const base = {
  preset: "custom" as const,
  host: "imap.acme-books.test",
  port: 993,
  security: "tls" as const,
  username: "robot@acme-books.test",
  password: PASSWORD,
  folder: "INBOX",
  enabled: true,
  maxAgeDays: 60,
};

const DAY = 24 * 60 * 60 * 1000;
const recent = () => new Date(Date.now() - 2 * DAY);
const old = () => new Date(Date.now() - 200 * DAY);
const msg = (uid: number, extra: Partial<FakeMessage> = {}): FakeMessage => ({
  uid,
  messageId: `<m${uid}@mail.test>`,
  internalDate: recent(),
  bodyStructure: { type: "application/pdf", part: "1", size: 100 },
  parts: { "1": Buffer.from("%PDF-1.7 hello world") },
  ...extra,
});

describe("mailbox imap", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  let orgId: string;

  async function newOrg(withAccount = true): Promise<string> {
    n++;
    const [org] = await dbHolder.current
      .insert(organisations)
      .values(testOrg({ name: `Org ${n}`, slug: `org-${n}` }))
      .returning();
    if (withAccount) {
      const saved = await saveMailbox(dbHolder.current, org.id, base);
      if (saved.kind !== "ok") throw new Error("setup failed");
    }
    return org.id;
  }

  async function syncRow(forOrg = orgId) {
    const [acct] = await dbHolder.current
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, forOrg));
    const [row] = await dbHolder.current
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, forOrg),
          eq(connectorSyncStates.connector, `mailbox:${acct.id}`),
        ),
      );
    return row;
  }

  /** Runs a poll and records the UIDs handed over. */
  async function poll(
    handler: (m: MailboxMessage) => Promise<void> = async () => {},
    opts: Parameters<typeof pollMailbox>[3] = {},
  ) {
    const seen: number[] = [];
    const outcome = await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async (m) => {
        seen.push(m.uid);
        await handler(m);
      },
      opts,
    );
    return { seen, outcome };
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
    process.env.ENCRYPTION_KEY = "cd".repeat(32);
    resetServer();
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    orgId = await newOrg();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("test connection (AC-7, AC-8, AC-17)", () => {
    it("lists folders with counts, disables logging, and logs out", async () => {
      server.folders = [
        { path: "INBOX", specialUse: "\\Inbox", status: { messages: 12 } },
        { path: "Invoices", status: { messages: 3 } },
        { path: "Odd" },
      ];
      const result = await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      expect(result).toEqual({
        kind: "ok",
        truncated: false,
        folders: [
          { path: "INBOX", specialUse: "\\Inbox", messages: 12 },
          { path: "Invoices", messages: 3 },
          { path: "Odd", messages: null },
        ],
      });
      expect(server.constructed).toHaveLength(1);
      expect(server.constructed[0].logger).toBe(false);
      expect(server.loggedOut).toBe(1);
    });

    it("says so when the folder list was cut at 500", async () => {
      server.folders = Array.from({ length: 501 }, (_, i) => ({
        path: `F${i}`,
        status: { messages: 1 },
      }));
      const result = await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      if (result.kind !== "ok") throw new Error("expected ok");
      expect(result.folders).toHaveLength(500);
      expect(result.truncated).toBe(true);
    });

    it("closes the client and reports auth_failed without server text", async () => {
      server.connectError = Object.assign(new Error("NO secret server text"), {
        authenticationFailed: true,
        responseText: "secret server text",
      });
      const result = await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      expect(result).toEqual({ kind: "error", code: "auth_failed" });
      expect(JSON.stringify(result)).not.toContain("secret");
      expect(server.closed).toBe(1);
    });

    it.each([
      ["CONNECT_TIMEOUT", "timeout"],
      ["ECONNREFUSED", "connect_failed"],
      ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls_failed"],
    ])("maps %s to %s", async (code, expected) => {
      server.connectError = Object.assign(new Error("x"), { code });
      expect(
        await testMailboxConnection(
          orgId,
          base,
          orgScope(dbHolder.current, orgId),
        ),
      ).toEqual({
        kind: "error",
        code: expected,
      });
    });

    it("closes the client when listing fails", async () => {
      server.folders = null as unknown as typeof server.folders;
      const result = await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      expect(result.kind).toBe("error");
      expect(server.loggedOut).toBe(1);
    });

    it("throttles a second test within 15 seconds, without connecting", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-05-01T10:00:00Z"));
      expect(
        (
          await testMailboxConnection(
            orgId,
            base,
            orgScope(dbHolder.current, orgId),
          )
        ).kind,
      ).toBe("ok");
      vi.setSystemTime(new Date("2026-05-01T10:00:10Z"));
      expect(
        await testMailboxConnection(
          orgId,
          base,
          orgScope(dbHolder.current, orgId),
        ),
      ).toEqual({
        kind: "error",
        code: "throttled",
      });
      expect(server.constructed).toHaveLength(1);
      vi.setSystemTime(new Date("2026-05-01T10:00:16Z"));
      expect(
        (
          await testMailboxConnection(
            orgId,
            base,
            orgScope(dbHolder.current, orgId),
          )
        ).kind,
      ).toBe("ok");
    });

    it("throttles before the first save too", async () => {
      const unsaved = await newOrg(false);
      expect(
        (
          await testMailboxConnection(
            unsaved,
            base,
            orgScope(dbHolder.current, unsaved),
          )
        ).kind,
      ).toBe("ok");
      expect(
        await testMailboxConnection(
          unsaved,
          base,
          orgScope(dbHolder.current, unsaved),
        ),
      ).toEqual({
        kind: "error",
        code: "throttled",
      });
      expect(server.constructed).toHaveLength(1);
    });

    it("throttles per org, not globally", async () => {
      const other = await newOrg(false);
      await testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      expect(
        (
          await testMailboxConnection(
            other,
            base,
            orgScope(dbHolder.current, other),
          )
        ).kind,
      ).toBe("ok");
    });
  });

  describe("poll (AC-14, AC-15, AC-16)", () => {
    it("reads the age window, oldest first, read-only, handing over metadata only", async () => {
      setMessages([msg(1, { internalDate: old() }), msg(2), msg(3)]);
      const received: MailboxMessage[] = [];
      const { seen, outcome } = await poll(async (m) => {
        received.push(m);
      });
      expect(seen).toEqual([2, 3]);
      expect(outcome).toEqual({
        kind: "ok",
        processed: 2,
        skipped: 0,
        lastUid: 3,
      });
      expect(server.lockOptions).toEqual([{ readOnly: true }]);
      expect(Object.keys(received[0]).sort()).toEqual([
        "bodyStructure",
        "date",
        "download",
        "messageId",
        "uid",
      ]);
      expect(received[0].messageId).toBe("<m2@mail.test>");
      expect(server.locksReleased).toBe(1);
      expect(server.loggedOut).toBe(1);
      // only allow-listed methods were used (the double throws on any other)
      expect(new Set(server.calls)).toEqual(
        new Set([
          "connect",
          "getMailboxLock",
          "search",
          "fetch",
          "logout",
          "close",
        ]),
      );
    });

    it("hands over nothing on a second poll with no new mail", async () => {
      setMessages([msg(1), msg(2)]);
      await poll();
      server.calls = [];
      const { seen, outcome } = await poll();
      expect(seen).toEqual([]);
      expect(outcome).toMatchObject({ kind: "ok", processed: 0, lastUid: 2 });
      expect(server.calls).not.toContain("search");
    });

    it("hands over only newer UIDs even when the server returns an older last message", async () => {
      setMessages([msg(1), msg(2), msg(3)]);
      await poll();
      // the server predicts UID 5 next but has nothing above 3, so `4:*`
      // answers with the last message (3), which is below the cursor
      server.mailbox = { ...server.mailbox, uidNext: 5 };
      const { seen } = await poll();
      expect(server.searchQueries.at(-1)).toEqual({ uid: "4:*" });
      expect(seen).toEqual([]);
    });

    it("picks up new mail after the cursor", async () => {
      setMessages([msg(1), msg(2)]);
      await poll();
      setMessages([msg(1), msg(2), msg(3), msg(4)]);
      const { seen } = await poll();
      expect(seen).toEqual([3, 4]);
    });

    it("re-reads the window when uidValidity changes", async () => {
      setMessages([msg(1), msg(2)], BigInt(1));
      await poll();
      setMessages([msg(1), msg(2)], BigInt(2));
      const { seen, outcome } = await poll();
      expect(seen).toEqual([1, 2]);
      expect(outcome.kind).toBe("ok");
      expect((await syncRow()).lastCountsJson).toMatchObject({ reset: true });
      expect((await syncRow()).cursorJson).toMatchObject({ uidValidity: "2" });
    });

    it("re-reads the window when the folder changes", async () => {
      setMessages([msg(1), msg(2)]);
      await poll();
      await saveMailbox(dbHolder.current, orgId, {
        ...base,
        password: "",
        folder: "Invoices",
      });
      const { seen } = await poll();
      expect(seen).toEqual([1, 2]);
    });

    it("does not read older mail when the window is empty", async () => {
      setMessages([
        msg(1, { internalDate: old() }),
        msg(2, { internalDate: old() }),
      ]);
      const first = await poll();
      expect(first.seen).toEqual([]);
      setMessages([
        msg(1, { internalDate: old() }),
        msg(2, { internalDate: old() }),
        msg(3),
      ]);
      const second = await poll();
      expect(second.seen).toEqual([3]);
    });

    it("keeps the age window when the first message of a first run fails", async () => {
      setMessages([msg(1, { internalDate: old() }), msg(2), msg(3)]);
      const failOn2 = async (m: MailboxMessage) => {
        if (m.uid === 2) throw new Error("boom");
      };
      expect((await poll(failOn2)).outcome.kind).toBe("error");
      const second = await poll();
      expect(second.seen).toEqual([2, 3]);
    });

    it("never hands over older mail that sits between window mail, on later polls", async () => {
      setMessages([
        msg(1, { internalDate: old() }),
        msg(2),
        msg(3, { internalDate: old() }),
      ]);
      expect((await poll()).seen).toEqual([2]);
      setMessages([
        msg(1, { internalDate: old() }),
        msg(2),
        msg(3, { internalDate: old() }),
        msg(4),
      ]);
      const second = await poll();
      // new mail is not filtered by the first read's window
      expect(second.seen).toEqual([4]);
    });

    it("applies the first read's age window across pages", async () => {
      setMessages([msg(1), msg(2, { internalDate: old() }), msg(3), msg(4)]);
      const first = await poll(undefined, { maxMessagesPerRun: 1 });
      expect(first.seen).toEqual([1]);
      const second = await poll(undefined, { maxMessagesPerRun: 1 });
      expect(second.seen).toEqual([3]);
      const third = await poll(undefined, { maxMessagesPerRun: 1 });
      expect(third.seen).toEqual([4]);
      expect((await poll()).seen).toEqual([]);
    });

    it("finishes the open backlog first, then reads mail that arrived later without the age filter", async () => {
      setMessages([msg(1), msg(2)]);
      expect((await poll(undefined, { maxMessagesPerRun: 1 })).seen).toEqual([
        1,
      ]);
      setMessages([msg(1), msg(2), msg(3, { internalDate: old() })]);
      const second = await poll(undefined, { maxMessagesPerRun: 1 });
      expect(second.seen).toEqual([2]);
      const third = await poll(undefined, { maxMessagesPerRun: 1 });
      expect(third.seen).toEqual([3]);
    });

    it("applies the first read's age window after a failed first run", async () => {
      setMessages([msg(1), msg(2, { internalDate: old() }), msg(3)]);
      const failOn1 = async (m: MailboxMessage) => {
        if (m.uid === 1) throw new Error("boom");
      };
      expect((await poll(failOn1)).outcome.kind).toBe("error");
      expect((await poll(failOn1)).outcome.kind).toBe("error");
      expect((await poll()).seen).toEqual([1, 3]);
    });

    it("does not filter mail that arrives after the first read by age", async () => {
      setMessages([msg(1)]);
      await poll();
      setMessages([msg(1), msg(2, { internalDate: old() })]);
      expect((await poll()).seen).toEqual([2]);
    });

    it("treats a refused search as an error and leaves the cursor alone", async () => {
      setMessages([msg(1), msg(2)]);
      server.searchFails = true;
      expect((await poll()).outcome).toEqual({
        kind: "error",
        code: "unknown",
      });
      expect((await syncRow()).cursorJson).toBeNull();
      server.searchFails = false;
      expect((await poll()).seen).toEqual([1, 2]);
    });

    it("stops at a handler error and keeps the cursor at the last success", async () => {
      setMessages([msg(1), msg(2), msg(3)]);
      const { seen, outcome } = await poll(async (m) => {
        if (m.uid === 2) throw new Error("boom with secret");
      });
      expect(seen).toEqual([1, 2]);
      expect(outcome).toEqual({ kind: "error", code: "handler_failed" });
      expect((await syncRow()).cursorJson).toMatchObject({
        lastUid: 1,
        failedUid: 2,
        failCount: 1,
      });
      expect((await syncRow()).lastError).toBe("handler_failed");
      expect(server.locksReleased).toBe(1);
      expect(server.loggedOut).toBe(1);
      // a later run retries the same message
      const retry = await poll();
      expect(retry.seen).toEqual([2, 3]);
      expect(retry.outcome).toMatchObject({ kind: "ok", processed: 2 });
      expect((await syncRow()).lastError).toBeNull();
    });

    it("skips a message that fails three runs in a row and goes on", async () => {
      setMessages([msg(1), msg(2), msg(3)]);
      const failOn2 = async (m: MailboxMessage) => {
        if (m.uid === 2) throw new Error("always fails");
      };
      expect((await poll(failOn2)).outcome.kind).toBe("error");
      expect((await poll(failOn2)).outcome.kind).toBe("error");
      expect((await syncRow()).cursorJson).toMatchObject({ failCount: 2 });
      const third = await poll(failOn2);
      expect(third.seen).toEqual([2, 3]);
      expect(third.outcome).toEqual({
        kind: "ok",
        processed: 1,
        skipped: 1,
        lastUid: 3,
      });
      expect((await syncRow()).lastCountsJson).toMatchObject({ skipped: 1 });
      expect((await syncRow()).cursorJson).not.toHaveProperty("failedUid");
      expect((await poll(failOn2)).seen).toEqual([]);
    });

    it("never counts a fault of our own side against the mail", async () => {
      setMessages([msg(1), msg(2)]);
      const storageDown = async (m: MailboxMessage) => {
        if (m.uid === 2) throw new OwnSideFault();
      };
      for (let i = 0; i < 5; i++) {
        const run = await poll(storageDown);
        expect(run.outcome).toEqual({ kind: "error", code: "handler_failed" });
      }
      expect((await syncRow()).cursorJson).not.toHaveProperty("failCount");
      // the mail is still there when our side is back
      expect((await poll()).seen).toEqual([2]);
    });

    it("counts failures per message, not across messages", async () => {
      setMessages([msg(1), msg(2)]);
      await poll(async (m) => {
        if (m.uid === 1) throw new Error("x");
      });
      await poll(async (m) => {
        if (m.uid === 1) throw new Error("x");
      });
      // message 1 now succeeds, message 2 fails: its own count starts at 1
      const run = await poll(async (m) => {
        if (m.uid === 2) throw new Error("y");
      });
      expect(run.outcome).toEqual({ kind: "error", code: "handler_failed" });
      expect((await syncRow()).cursorJson).toMatchObject({
        lastUid: 1,
        failedUid: 2,
        failCount: 1,
      });
    });

    it("stops at maxMessagesPerRun and fetches only that many", async () => {
      setMessages(Array.from({ length: 3000 }, (_, i) => msg(i + 1)));
      const first = await poll(undefined, { maxMessagesPerRun: 200 });
      expect(first.seen).toHaveLength(200);
      expect(first.seen[0]).toBe(1);
      expect(server.fetchRanges[0].split(",")).toHaveLength(200);
      const second = await poll(undefined, { maxMessagesPerRun: 200 });
      expect(second.seen[0]).toBe(201);
      expect(second.seen).toHaveLength(200);
    });

    it("passes maxBytes unchanged to download and rejects odd part ids", async () => {
      setMessages([msg(1, { parts: { "1.2": Buffer.alloc(100, 1) } })]);
      let streamed = 0;
      let odd: unknown = "unset";
      await poll(async (m) => {
        const stream = await m.download("1.2", { maxBytes: 16 });
        for await (const chunk of stream ?? []) streamed += chunk.length;
        odd = await m.download("1.2; DELETE", { maxBytes: 16 });
      });
      expect(server.downloads).toEqual([
        { uid: "1", part: "1.2", options: { uid: true, maxBytes: 16 } },
      ]);
      expect(streamed).toBe(16);
      expect(odd).toBeNull();
    });

    it("returns null for a part that does not exist", async () => {
      setMessages([msg(1)]);
      let result: unknown = "unset";
      await poll(async (m) => {
        result = await m.download("9", { maxBytes: 10 });
      });
      expect(result).toBeNull();
    });

    it("reports not_configured when there is no account or it is disabled", async () => {
      const none = await newOrg(false);
      expect(
        await pollMailbox(
          orgScope(dbHolder.current, none),
          none,
          async () => {},
        ),
      ).toEqual({
        kind: "error",
        code: "not_configured",
      });
      await setMailboxAccountEnabled(orgId, false, dbHolder.current);
      expect((await poll()).outcome).toEqual({
        kind: "error",
        code: "not_configured",
      });
      expect(server.constructed).toHaveLength(0);
    });

    it("records an auth failure once and clears it on the next success", async () => {
      server.connectError = Object.assign(new Error("x"), {
        authenticationFailed: true,
      });
      const failed = await poll();
      expect(failed.outcome).toEqual({ kind: "error", code: "auth_failed" });
      expect((await syncRow()).lastError).toBe("auth_failed");
      expect(server.constructed).toHaveLength(1);
      server.connectError = null;
      setMessages([msg(1)]);
      await poll();
      const row = await syncRow();
      expect(row.lastError).toBeNull();
      expect(row.lastSuccessAt).not.toBeNull();
    });

    it("reports a missing folder", async () => {
      server.lockError = Object.assign(new Error("no such folder"), {
        mailboxMissing: true,
      });
      expect((await poll()).outcome).toEqual({
        kind: "error",
        code: "folder_not_found",
      });
      expect(server.loggedOut).toBe(1);
    });

    it("does not bring the sync row back when the account is deleted mid-run", async () => {
      setMessages([msg(1)]);
      await poll(async () => {
        await dbHolder.current
          .delete(mailboxAccounts)
          .where(eq(mailboxAccounts.orgId, orgId));
      });
      const rows = await dbHolder.current
        .select()
        .from(connectorSyncStates)
        .where(eq(connectorSyncStates.orgId, orgId));
      expect(rows.filter((r) => r.cursorJson !== null)).toHaveLength(0);
    });
  });

  describe("hostile servers and mail", () => {
    it("stops a handler that never returns at the total timeout", async () => {
      setMessages([msg(1)]);
      const { outcome } = await poll(() => new Promise<void>(() => {}), {
        totalTimeoutMs: 30,
      });
      expect(outcome).toEqual({ kind: "error", code: "timeout" });
      expect(server.loggedOut).toBe(1);
      expect(server.closed).toBeGreaterThan(0);
      expect((await syncRow()).lastError).toBe("timeout");
    });

    it("does not wait on a logout that never answers", async () => {
      vi.useFakeTimers();
      server.logoutHangs = true;
      const run = testMailboxConnection(
        orgId,
        base,
        orgScope(dbHolder.current, orgId),
      );
      await vi.advanceTimersByTimeAsync(6000);
      expect((await run).kind).toBe("ok");
      expect(server.closed).toBeGreaterThan(0);
    });

    it("hands over no structure that is too large or too deep", async () => {
      const wide = {
        type: "multipart/mixed",
        childNodes: Array.from({ length: 600 }, (_, i) => ({
          type: "text/plain",
          part: String(i + 1),
        })),
      };
      let deep: Record<string, unknown> = { type: "text/plain", part: "1" };
      for (let i = 0; i < 40; i++) {
        deep = { type: "multipart/mixed", childNodes: [deep] };
      }
      setMessages([
        msg(1, { bodyStructure: wide }),
        msg(2, { bodyStructure: deep }),
        msg(3),
      ]);
      const structures: unknown[] = [];
      await poll(async (m) => {
        structures.push(m.bodyStructure);
      });
      expect(structures[0]).toBeNull();
      expect(structures[1]).toBeNull();
      expect(structures[2]).not.toBeNull();
    });

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5])(
      "refuses maxBytes %s instead of reading without a limit",
      async (maxBytes) => {
        setMessages([msg(1)]);
        const { outcome } = await poll(async (m) => {
          await m.download("1", { maxBytes });
        });
        expect(outcome.kind).toBe("error");
        expect(server.downloads).toEqual([]);
      },
    );

    it("keeps a failing download stream from crashing the process", async () => {
      setMessages([msg(1)]);
      let listeners = 0;
      await poll(async (m) => {
        const stream = await m.download("1", { maxBytes: 100 });
        listeners = stream?.listenerCount("error") ?? 0;
        stream?.destroy(new Error("connection dropped"));
      });
      expect(listeners).toBeGreaterThan(0);
    });
  });
});
