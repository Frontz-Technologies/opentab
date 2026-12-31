import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import type { UIMessage } from "ai";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  aiChatThreads,
  organisations,
  proposals,
  users,
} from "@opentab/db/schema";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

import { loadThreadVersioned } from "@/lib/ai-threads/store";
import {
  AI_THREAD_LIMITS,
  createThread,
  deriveTitle,
  deleteThread,
  listThreads,
  loadThread,
  placeReply,
  prepareTurn,
  saveThread,
  shortenReply,
} from "@/lib/ai-threads";
import {
  deleteAiThread,
  listAiThreads,
  loadAiThread,
} from "@/lib/actions/ai-threads";
import { clearOrgData } from "@/lib/demo/populate";

function msg(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

const ID = {
  a1: "00000000-0000-4000-8000-0000000000a1",
  a2: "00000000-0000-4000-8000-0000000000a2",
  mate: "00000000-0000-4000-8000-0000000000b1",
  other: "00000000-0000-4000-8000-0000000000c1",
  missing: "00000000-0000-4000-8000-0000000000ff",
};

describe("ai threads store", () => {
  let teardown: () => Promise<void>;
  let db: typeof dbHolder.current;
  let orgA: string;
  let orgB: string;

  const alice = { org: () => orgA, user: "user-alice" };
  const mate = { org: () => orgA, user: "user-mate" };
  const mallory = { org: () => orgB, user: "user-mallory" };

  function session(who: typeof alice) {
    return { org: { id: who.org() }, user: { id: who.user }, role: "owner" };
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [a] = await db
      .insert(organisations)
      .values(testOrg({ name: "Org A", slug: "threads-org-a" }))
      .returning();
    const [b] = await db
      .insert(organisations)
      .values(testOrg({ name: "Org B", slug: "threads-org-b" }))
      .returning();
    orgA = a.id;
    orgB = b.id;
    for (const who of [alice, mate, mallory]) {
      await db.insert(users).values({
        id: who.user,
        email: `${who.user}@example.com`,
        name: who.user,
      });
    }
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(async () => {
    getSessionMock.mockReset();
    await db.delete(aiChatThreads);
  });

  it("saves and loads the same messages", async () => {
    const messages: UIMessage[] = [
      msg("u1", "hello"),
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "text", text: "Hi", state: "done" },
          {
            type: "tool-getRevenueSummary",
            toolCallId: "c1",
            state: "output-available",
            input: { year: 2026 },
            output: { total: "10.00" },
          } as never,
        ],
      },
    ];
    expect(await createThread(orgA, alice.user, ID.a1, "hello")).toBe(true);
    expect(await saveThread(orgA, alice.user, ID.a1, messages)).toBe("saved");

    expect(await loadThread(orgA, alice.user, ID.a1)).toEqual({
      id: ID.a1,
      title: "hello",
      messages,
    });
  });

  it("lists newest first and only the caller's own threads", async () => {
    await createThread(orgA, alice.user, ID.a1, "first");
    await createThread(orgA, alice.user, ID.a2, "second");
    await createThread(orgA, mate.user, ID.mate, "mate's");
    await createThread(orgB, mallory.user, ID.other, "other org");
    await saveThread(orgA, alice.user, ID.a1, [msg("u1", "bump")]);

    expect((await listThreads(orgA, alice.user)).map((t) => t.title)).toEqual([
      "first",
      "second",
    ]);
    expect((await listThreads(orgA, mate.user)).map((t) => t.title)).toEqual([
      "mate's",
    ]);
    expect(await listThreads(orgB, alice.user)).toEqual([]);
  });

  describe("another user of the same organisation, and another organisation", () => {
    beforeEach(async () => {
      await createThread(orgA, alice.user, ID.a1, "private");
      await saveThread(orgA, alice.user, ID.a1, [msg("u1", "secret")]);
    });

    it.each([
      ["same org, other user", () => [orgA, mate.user] as const],
      ["other org, other user", () => [orgB, mallory.user] as const],
      ["other org, same user id", () => [orgB, alice.user] as const],
    ])("%s cannot load, save, delete or list it", async (_n, who) => {
      const [org, user] = who();
      expect(await loadThread(org, user, ID.a1)).toBeNull();
      expect(await saveThread(org, user, ID.a1, [msg("u9", "x")])).toBe(
        "not_found",
      );
      expect(await deleteThread(org, user, ID.a1)).toBe(false);
      expect((await listThreads(org, user)).map((t) => t.id)).not.toContain(
        ID.a1,
      );

      const row = await loadThread(orgA, alice.user, ID.a1);
      expect(row?.messages).toEqual([msg("u1", "secret")]);
    });

    it("cannot take over the id by creating a thread with it", async () => {
      expect(await createThread(orgA, mate.user, ID.a1, "mine now")).toBe(
        false,
      );
      expect((await loadThread(orgA, alice.user, ID.a1))?.title).toBe(
        "private",
      );
    });
  });

  it("writes only when the stored thread is still the one that was read", async () => {
    await createThread(orgA, alice.user, ID.a1, "race");
    await saveThread(orgA, alice.user, ID.a1, [msg("u1", "a")]);
    const read = await loadThreadVersioned(orgA, alice.user, ID.a1);

    expect(
      await saveThread(
        orgA,
        alice.user,
        ID.a1,
        [msg("u2", "b")],
        read!.version,
      ),
    ).toBe("saved");
    expect(
      await saveThread(
        orgA,
        alice.user,
        ID.a1,
        [msg("u3", "c")],
        read!.version,
      ),
    ).toBe("conflict");
    expect((await loadThread(orgA, alice.user, ID.a1))?.messages).toEqual([
      msg("u2", "b"),
    ]);
  });

  it("stores past the soft caps and refuses only past the hard limits", async () => {
    await createThread(orgA, alice.user, ID.a1, "big");
    const overSoft = Array.from(
      { length: AI_THREAD_LIMITS.maxMessages + 1 },
      (_, i) => msg(`m${i}`, "x"),
    );
    expect(await saveThread(orgA, alice.user, ID.a1, overSoft)).toBe("saved");
    const bigText = [msg("m1", "y".repeat(AI_THREAD_LIMITS.maxJsonBytes * 2))];
    expect(await saveThread(orgA, alice.user, ID.a1, bigText)).toBe("saved");

    const tooMany = Array.from(
      { length: AI_THREAD_LIMITS.hardMaxMessages + 1 },
      (_, i) => msg(`m${i}`, "x"),
    );
    expect(await saveThread(orgA, alice.user, ID.a1, tooMany)).toBe(
      "too_large",
    );
    const tooBig = [
      msg("m1", "y".repeat(AI_THREAD_LIMITS.hardMaxJsonBytes + 1)),
    ];
    expect(await saveThread(orgA, alice.user, ID.a1, tooBig)).toBe("too_large");
    expect((await loadThread(orgA, alice.user, ID.a1))?.messages).toEqual(
      bigText,
    );
  });

  it("places a reply by id, after the message it answers", () => {
    const a1 = { ...msg("a1", "reply 1"), role: "assistant" as const };
    const a2 = { ...msg("a2", "reply 2"), role: "assistant" as const };
    const current = [msg("u1", "q1"), msg("u2", "q2")];

    expect(placeReply(current, a1, "u1").map((m) => m.id)).toEqual([
      "u1",
      "a1",
      "u2",
    ]);
    const edited = { ...a1, parts: [{ type: "text" as const, text: "new" }] };
    expect(placeReply([msg("u1", "q1"), a1, a2], edited, "u1")).toEqual([
      msg("u1", "q1"),
      edited,
      a2,
    ]);
    expect(placeReply(current, a1, "gone").map((m) => m.id)).toEqual([
      "u1",
      "u2",
      "a1",
    ]);
  });

  it("keeps a reply with a pending approval card as the last message", () => {
    const card: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-createDraftExpense",
          toolCallId: "c1",
          state: "approval-requested",
          input: {},
          approval: { id: "ap", signature: "sig" },
        } as never,
      ],
    };

    expect(
      placeReply([msg("u1", "q1"), msg("u2", "q2")], card, "u1").map(
        (m) => m.id,
      ),
    ).toEqual(["u1", "u2", "a1"]);
  });

  it("moves an already stored reply with a pending card to the end", () => {
    const card: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-createDraftExpense",
          toolCallId: "c1",
          state: "approval-requested",
          input: {},
          approval: { id: "ap", signature: "sig" },
        } as never,
      ],
    };

    expect(
      placeReply([msg("u1", "q1"), card, msg("u2", "q2")], card, "u1").map(
        (m) => m.id,
      ),
    ).toEqual(["u1", "u2", "a1"]);
  });

  it("shortens a runaway reply but keeps its approval card", () => {
    const reply: UIMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "text", text: "z".repeat(50_000) },
        {
          type: "tool-getRevenueSummary",
          toolCallId: "c1",
          state: "output-available",
          input: {},
          output: { rows: "r".repeat(50_000) },
        } as never,
        {
          type: "tool-createDraftExpense",
          toolCallId: "c2",
          state: "approval-requested",
          input: { a: 1 },
          approval: { id: "ap", signature: "sig" },
        } as never,
      ],
    };

    const short = shortenReply(reply);

    expect(JSON.stringify(short).length).toBeLessThan(6000);
    expect(JSON.stringify(short)).toContain("Reply shortened");
    // The chat shows the note translated, from this code.
    expect(short.parts.at(-1)).toMatchObject({
      type: "text",
      providerMetadata: { opentab: { note: "shortened" } },
    });
    expect(short.parts[2]).toEqual(reply.parts[2]);
  });

  it("cuts a title without splitting an emoji and drops NUL", () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467}";
    expect(deriveTitle(family.repeat(70))).toBe(family.repeat(60));
    expect(deriveTitle("a".repeat(59) + family + "zz")).toBe(
      "a".repeat(59) + family,
    );
    expect(deriveTitle("a\u0000b")).toBe("ab");
  });

  it("keeps the newest 50 threads per user and organisation", async () => {
    for (let i = 0; i < AI_THREAD_LIMITS.maxThreads; i++) {
      await db.insert(aiChatThreads).values({
        orgId: orgA,
        userId: alice.user,
        title: `t${i}`,
        messagesJson: "[]",
        updatedAt: new Date(2026, 0, 1, 0, i),
      });
    }
    await db.insert(aiChatThreads).values({
      orgId: orgA,
      userId: mate.user,
      title: "mate",
      messagesJson: "[]",
      updatedAt: new Date(2020, 0, 1),
    });

    expect(await createThread(orgA, alice.user, ID.a1, "newest")).toBe(true);

    const titles = (await listThreads(orgA, alice.user)).map((t) => t.title);
    expect(titles).toHaveLength(AI_THREAD_LIMITS.maxThreads);
    expect(titles[0]).toBe("newest");
    expect(titles).not.toContain("t0");
    expect(await listThreads(orgA, mate.user)).toHaveLength(1);
  });

  it("removes threads with the organisation and with the user", async () => {
    const [temp] = await db
      .insert(organisations)
      .values(testOrg({ name: "Temp", slug: "threads-org-temp" }))
      .returning();
    await db.insert(users).values({
      id: "user-temp",
      email: "temp@example.com",
      name: "Temp",
    });
    await createThread(temp.id, "user-temp", ID.a1, "t");
    await createThread(orgA, "user-temp", ID.a2, "t2");

    await db.delete(organisations).where(eq(organisations.id, temp.id));
    expect(await loadThread(temp.id, "user-temp", ID.a1)).toBeNull();
    await db.delete(users).where(eq(users.id, "user-temp"));
    expect(await loadThread(orgA, "user-temp", ID.a2)).toBeNull();
  });

  it("clearOrgData removes the organisation's threads and no others", async () => {
    await createThread(orgA, alice.user, ID.a1, "a");
    await createThread(orgA, mate.user, ID.mate, "m");
    await createThread(orgB, mallory.user, ID.other, "b");

    await clearOrgData(db as never, orgA);

    expect(await listThreads(orgA, alice.user)).toEqual([]);
    expect(await listThreads(orgA, mate.user)).toEqual([]);
    expect(await listThreads(orgB, mallory.user)).toHaveLength(1);
  });

  it("clearOrgData removes the organisation's proposals, with and without a thread, and no others", async () => {
    await createThread(orgA, alice.user, ID.a1, "a");
    await createThread(orgB, mallory.user, ID.other, "b");
    const base = {
      capability: "update_contact",
      input: {},
      diff: {},
      expiresAt: new Date(Date.now() + 1000),
    };
    await db.insert(proposals).values([
      {
        ...base,
        orgId: orgA,
        userId: alice.user,
        channel: "agent",
        actorKind: "agent",
        threadId: ID.a1,
      },
      {
        ...base,
        orgId: orgA,
        userId: alice.user,
        channel: "mcp",
        actorKind: "mcp_client",
        mcpClientId: "client-1",
      },
      {
        ...base,
        orgId: orgB,
        userId: mallory.user,
        channel: "agent",
        actorKind: "agent",
        threadId: ID.other,
      },
    ]);

    await clearOrgData(db as never, orgA);

    const left = await db.select().from(proposals);
    expect(left.map((p) => p.orgId)).toEqual([orgB]);
  });

  describe("server actions", () => {
    beforeEach(async () => {
      await createThread(orgA, alice.user, ID.a1, "private");
    });

    const listed = async () => {
      const r = await listAiThreads();
      return r.ok ? r.data.threads.map((t) => t.id) : null;
    };
    const code = async (
      r: Promise<{ ok: boolean; error?: { code: string } }>,
    ) => {
      const x = await r;
      return x.ok ? "ok" : x.error?.code;
    };

    it("refuse every call without a session", async () => {
      getSessionMock.mockResolvedValue(null);
      await expect(listAiThreads()).rejects.toThrow("Unauthorized");
      await expect(loadAiThread({ id: ID.a1 })).rejects.toThrow("Unauthorized");
      await expect(deleteAiThread({ id: ID.a1 })).rejects.toThrow(
        "Unauthorized",
      );
    });

    it("let the owner list, load and delete", async () => {
      getSessionMock.mockResolvedValue(session(alice));
      expect(await listed()).toEqual([ID.a1]);
      const loaded = await loadAiThread({ id: ID.a1 });
      expect(loaded.ok && loaded.data.title).toBe("private");
      expect(await code(deleteAiThread({ id: ID.a1 }))).toBe("ok");
      expect(await listed()).toEqual([]);
    });

    it.each([
      ["same org, other user", () => session(mate)],
      ["other org", () => session(mallory)],
    ])("%s cannot list, load or delete by id", async (_n, make) => {
      getSessionMock.mockResolvedValue(make());
      expect(await listed()).toEqual([]);
      expect(await code(loadAiThread({ id: ID.a1 }))).toBe("not_found");
      expect(await code(deleteAiThread({ id: ID.a1 }))).toBe("not_found");
      expect(await loadThread(orgA, alice.user, ID.a1)).not.toBeNull();
    });

    it("refuse unknown, non-UUID and malformed ids, and unknown fields", async () => {
      getSessionMock.mockResolvedValue(session(alice));
      for (const input of [
        { id: "not-a-uuid" },
        { id: ID.a1, extra: 1 },
        null,
        "x",
      ]) {
        expect(await code(loadAiThread(input))).toBe("invalid_input");
        expect(await code(deleteAiThread(input))).toBe("invalid_input");
      }
      expect(await code(loadAiThread({ id: ID.missing }))).toBe("not_found");
      expect(await loadThread(orgA, alice.user, ID.a1)).not.toBeNull();
    });
  });

  describe("prepareTurn", () => {
    it("creates the thread on the first message and titles it", async () => {
      const turn = await prepareTurn(orgA, alice.user, {
        id: ID.a1,
        message: msg("u1", "  What did I  earn?  "),
      });

      expect(turn).toMatchObject({ ok: true, threadId: ID.a1 });
      const stored = await loadThread(orgA, alice.user, ID.a1);
      expect(stored?.title).toBe("What did I earn?");
      expect(stored?.messages).toHaveLength(1);
    });

    it("answers 404 for a thread of another user or organisation and creates nothing", async () => {
      await createThread(orgA, alice.user, ID.a1, "private");
      for (const [org, user] of [
        [orgA, mate.user],
        [orgB, mallory.user],
      ] as const) {
        const turn = await prepareTurn(org, user, {
          id: ID.a1,
          message: msg("u1", "let me in"),
        });
        expect(turn).toMatchObject({ ok: false, status: 404 });
        expect(await listThreads(org, user)).toEqual([]);
      }
      expect((await loadThread(orgA, alice.user, ID.a1))?.messages).toEqual([]);
    });

    it("rejects a body that carries a messages history", async () => {
      const turn = await prepareTurn(orgA, alice.user, {
        id: ID.a1,
        messages: [msg("u1", "hi")],
      });
      expect(turn).toMatchObject({ ok: false, status: 400 });
      expect(await listThreads(orgA, alice.user)).toEqual([]);

      const both = await prepareTurn(orgA, alice.user, {
        id: ID.a1,
        message: msg("u1", "hi"),
        messages: [],
      });
      expect(both).toMatchObject({ ok: false, status: 400 });
    });

    it("creates no thread when the first message is not a valid user message", async () => {
      for (const message of [
        { id: "a1", role: "assistant", parts: [] },
        msg("u1", "   "),
        undefined,
      ]) {
        const turn = await prepareTurn(orgA, alice.user, {
          id: ID.a1,
          message,
        });
        expect(turn.ok).toBe(false);
      }
      expect(await listThreads(orgA, alice.user)).toEqual([]);
    });

    it("saves the new user message before the model runs and builds on it", async () => {
      await prepareTurn(orgA, alice.user, {
        id: ID.a1,
        message: msg("u1", "a"),
      });
      await saveThread(orgA, alice.user, ID.a1, [
        msg("u1", "a"),
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "b" }] },
      ]);

      const turn = await prepareTurn(orgA, alice.user, {
        id: ID.a1,
        message: msg("u2", "c"),
      });

      expect(turn.ok && turn.messages.map((m) => m.id)).toEqual([
        "u1",
        "a1",
        "u2",
      ]);
      expect(
        (await loadThread(orgA, alice.user, ID.a1))?.messages.map((m) => m.id),
      ).toEqual(["u1", "a1", "u2"]);
    });

    it("answers 413 when the thread is full", async () => {
      await createThread(orgA, alice.user, ID.a1, "full");
      await saveThread(
        orgA,
        alice.user,
        ID.a1,
        Array.from({ length: 99 }, (_, i) => msg(`m${i}`, "x")),
      );
      const turn = await prepareTurn(orgA, alice.user, {
        id: ID.a1,
        message: msg("new", "x"),
      });
      expect(turn).toEqual({
        ok: false,
        status: 413,
        message: "thread_full",
      });
    });
  });
});
