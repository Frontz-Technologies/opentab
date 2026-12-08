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
import { createTestDb } from "@opentab/db/test-utils";
import { aiChatThreads, organisations, users } from "@opentab/db/schema";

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

import { loadThreadVersioned } from "@/lib/ai-threads/store";
import {
  AI_THREAD_LIMITS,
  createThread,
  deleteThread,
  listThreads,
  loadThread,
  saveThread,
} from "@/lib/ai-threads";
import { clearOrgData } from "@/lib/demo/populate";

function msg(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

const ID = {
  a1: "00000000-0000-4000-8000-0000000000a1",
  a2: "00000000-0000-4000-8000-0000000000a2",
  mate: "00000000-0000-4000-8000-0000000000b1",
  other: "00000000-0000-4000-8000-0000000000c1",
};

describe("ai threads store", () => {
  let teardown: () => Promise<void>;
  let db: typeof dbHolder.current;
  let orgA: string;
  let orgB: string;

  const alice = { org: () => orgA, user: "user-alice" };
  const mate = { org: () => orgA, user: "user-mate" };
  const mallory = { org: () => orgB, user: "user-mallory" };

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [a] = await db
      .insert(organisations)
      .values({ name: "Org A", slug: "threads-org-a" })
      .returning();
    const [b] = await db
      .insert(organisations)
      .values({ name: "Org B", slug: "threads-org-b" })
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
      .values({ name: "Temp", slug: "threads-org-temp" })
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
});
