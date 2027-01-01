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

// Poll additions: early stop, visible skips, cursor reset, two runs at once,
// and one download stream open at a time.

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
  pollMailbox,
  resetMailboxCursor,
  type MailboxMessage,
} from "@/lib/mailbox";
import { saveMailbox } from "./helpers/mailbox-save";
import { rememberRefusedFile } from "@/lib/mailbox/errors";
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

const msg = (uid: number, extra: Partial<FakeMessage> = {}): FakeMessage => ({
  uid,
  messageId: `<m${uid}@mail.test>`,
  internalDate: new Date(Date.now() - 2 * 86_400_000),
  bodyStructure: { type: "application/pdf", part: "1", size: 100 },
  parts: { "1": Buffer.from("%PDF-1.7 one"), "2": Buffer.from("%PDF-1.7 two") },
  ...extra,
});

describe("mailbox poll: files groundwork", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  let orgId: string;

  async function syncRow() {
    const [acct] = await dbHolder.current
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    const [row] = await dbHolder.current
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, orgId),
          eq(connectorSyncStates.connector, `mailbox:${acct.id}`),
        ),
      );
    return row;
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
    n++;
    const [org] = await dbHolder.current
      .insert(organisations)
      .values(testOrg({ name: `Org ${n}`, slug: `files-org-${n}` }))
      .returning();
    orgId = org.id;
    const saved = await saveMailbox(dbHolder.current, orgId, base);
    if (saved.kind !== "ok") throw new Error("setup failed");
  });

  it("stops before the next message when shouldStop says so, and a later run continues", async () => {
    setMessages([msg(1), msg(2), msg(3)]);
    const seen: number[] = [];
    const first = await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async (m) => void seen.push(m.uid),
      {
        shouldStop: () => seen.length >= 1,
      },
    );
    expect(seen).toEqual([1]);
    expect(first).toMatchObject({ kind: "ok", processed: 1, stopped: true });
    expect((await syncRow()).cursorJson).toMatchObject({ lastUid: 1 });
    const later: number[] = [];
    await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async (m) => void later.push(m.uid),
    );
    expect(later).toEqual([2, 3]);
  });

  it("announces a message given up after three runs, and lists it", async () => {
    setMessages([msg(1), msg(2)]);
    const skipped: { uid: number; date: Date | null }[] = [];
    const run = () =>
      pollMailbox(
        orgScope(dbHolder.current, orgId),
        orgId,
        async (m) => {
          if (m.uid === 1) throw new Error("always");
        },
        { onSkipped: (info) => void skipped.push(info) },
      );
    await run();
    await run();
    expect(skipped).toEqual([]);
    const third = await run();
    expect(third).toMatchObject({ kind: "ok", skipped: 1, processed: 1 });
    expect(skipped).toHaveLength(1);
    expect(skipped[0].uid).toBe(1);
    const counts = (await syncRow()).lastCountsJson as Record<string, unknown>;
    expect(counts).toMatchObject({
      skipped: 1,
      skippedByReason: { handler_failed: 1 },
    });
    expect(JSON.stringify(counts)).not.toContain("mail.test");
  });

  it("does not skip while onSkipped fails, and tries again", async () => {
    setMessages([msg(1), msg(2)]);
    const fail = async (m: MailboxMessage) => {
      if (m.uid === 1) throw new Error("always");
    };
    for (let i = 0; i < 2; i++)
      await pollMailbox(orgScope(dbHolder.current, orgId), orgId, fail);
    const broken = await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      fail,
      {
        onSkipped: () => {
          throw new Error("cannot record");
        },
      },
    );
    expect(broken).toEqual({ kind: "error", code: "handler_failed" });
    expect((await syncRow()).cursorJson).toMatchObject({ lastUid: 0 });
    const called: number[] = [];
    const fixed = await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      fail,
      {
        onSkipped: (info) => void called.push(info.uid),
      },
    );
    expect(called).toEqual([1]);
    expect(fixed).toMatchObject({ kind: "ok", skipped: 1 });
  });

  it("merges the handler's tally into the saved counts", async () => {
    setMessages([msg(1)]);
    await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async () => {},
      {
        tally: { received: 2, known: 1, skippedByReason: { too_large: 1 } },
      },
    );
    expect((await syncRow()).lastCountsJson).toMatchObject({
      processed: 1,
      received: 2,
      known: 1,
      skippedByReason: { too_large: 1 },
    });
  });

  it("re-reads the window after resetMailboxCursor, including a skipped message", async () => {
    setMessages([msg(1), msg(2)]);
    const fail = async (m: MailboxMessage) => {
      if (m.uid === 1) throw new Error("temporary");
    };
    for (let i = 0; i < 3; i++)
      await pollMailbox(orgScope(dbHolder.current, orgId), orgId, fail);
    const seen: number[] = [];
    await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async (m) => void seen.push(m.uid),
    );
    expect(seen).toEqual([]);
    expect(await resetMailboxCursor(orgId, dbHolder.current)).toBe(true);
    expect((await syncRow()).cursorJson).toBeNull();
    await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async (m) => void seen.push(m.uid),
    );
    expect(seen).toEqual([1, 2]);
  });

  it("lists a mail given up for a file the database refused by that file's name", async () => {
    setMessages([msg(1)]);
    const refused = async () => {
      const err = new Error("refused");
      rememberRefusedFile(err, "bill.pdf");
      throw err;
    };
    const named: string[] = [];
    for (let i = 0; i < 3; i++) {
      await pollMailbox(orgScope(dbHolder.current, orgId), orgId, refused, {
        onSkipped: (info) => void named.push(info.name ?? ""),
      });
    }
    expect(named).toEqual(["bill.pdf"]);
    const counts = (await syncRow()).lastCountsJson as {
      givenUp?: { name: string }[];
    };
    expect(counts.givenUp).toMatchObject([{ name: "bill.pdf" }]);
  });

  it("keeps a given-up mail in the saved counts until the cursor is reset", async () => {
    setMessages([msg(1), msg(2)]);
    const fail = async (m: MailboxMessage) => {
      if (m.uid === 1) throw new Error("temporary");
    };
    for (let i = 0; i < 3; i++)
      await pollMailbox(orgScope(dbHolder.current, orgId), orgId, fail);
    const counts = (await syncRow()).lastCountsJson as {
      givenUp?: { uid: number; date: string | null; name: string }[];
    };
    expect(counts.givenUp).toHaveLength(1);
    expect(counts.givenUp![0]).toMatchObject({ uid: 1, name: "" });
    await resetMailboxCursor(orgId, dbHolder.current);
    const after = (await syncRow()).lastCountsJson as Record<string, unknown>;
    expect(after).not.toHaveProperty("givenUp");
    expect(after).toMatchObject({ skipped: 1 });
  });

  it("resetMailboxCursor answers false for an org with no mailbox", async () => {
    const [other] = await dbHolder.current
      .insert(organisations)
      .values(testOrg({ name: "Bare", slug: "files-bare" }))
      .returning();
    expect(await resetMailboxCursor(other.id, dbHolder.current)).toBe(false);
  });

  it("a second run at the same time cannot rewind the cursor", async () => {
    setMessages([msg(1), msg(2)]);
    let inner: Awaited<ReturnType<typeof pollMailbox>> | undefined;
    const outer = await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async (m) => {
        // While run A handles message 1, run B reads the whole folder.
        if (m.uid === 1 && !inner) {
          inner = await pollMailbox(
            orgScope(dbHolder.current, orgId),
            orgId,
            async () => {},
          );
        }
      },
    );
    expect(inner).toMatchObject({ kind: "ok", processed: 2, lastUid: 2 });
    expect(outer).toEqual({ kind: "error", code: "concurrent_run" });
    expect((await syncRow()).cursorJson).toMatchObject({ lastUid: 2 });
    expect((await syncRow()).lastError).toBeNull();
  });

  it("a reset while a run is going stops that run", async () => {
    setMessages([msg(1)]);
    await pollMailbox(orgScope(dbHolder.current, orgId), orgId, async () => {});
    setMessages([msg(1), msg(2), msg(3)]);
    const outer = await pollMailbox(
      orgScope(dbHolder.current, orgId),
      orgId,
      async (m) => {
        if (m.uid === 2) await resetMailboxCursor(orgId, dbHolder.current);
      },
    );
    expect(outer).toEqual({ kind: "error", code: "concurrent_run" });
    expect((await syncRow()).cursorJson).toBeNull();
  });

  it("destroys an unread stream before the next download and at the end of a message", async () => {
    setMessages([msg(1)]);
    const streams: NodeJS.ReadableStream[] = [];
    await pollMailbox(orgScope(dbHolder.current, orgId), orgId, async (m) => {
      const a = await m.download("1", { maxBytes: 100 });
      const b = await m.download("2", { maxBytes: 100 });
      streams.push(a as never, b as never);
      expect((a as { destroyed: boolean }).destroyed).toBe(true);
      expect((b as { destroyed: boolean }).destroyed).toBe(false);
    });
    expect((streams[1] as unknown as { destroyed: boolean }).destroyed).toBe(
      true,
    );
    expect(server.downloads).toHaveLength(2);
  });
});
