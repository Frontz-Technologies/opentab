import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase, testOrg } from "../test-utils";
import {
  aiChatThreads,
  organisations,
  proposals,
  users,
} from "../schema/index";

let db: TestDatabase;
let teardown: () => Promise<void>;
const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const THREAD_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const row = (over: Partial<typeof proposals.$inferInsert> = {}) => ({
  orgId: ORG_A,
  userId: "u1",
  channel: "agent",
  actorKind: "agent",
  capability: "update_contact",
  input: { id: "x" },
  diff: { email: ["a", "b"] },
  expiresAt: new Date(Date.now() + 1000),
  ...over,
});
const code = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (e: { code?: string; cause?: { code?: string } }) =>
      e.code ?? e.cause?.code ?? "unknown",
  );

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  await db
    .insert(users)
    .values({ id: "u1", email: "u1@example.test", name: "U" });
  await db
    .insert(organisations)
    .values([
      testOrg({ id: ORG_A, name: "A", slug: "a", defaultCurrency: "EUR" }),
      testOrg({ id: ORG_B, name: "B", slug: "b", defaultCurrency: "EUR" }),
    ]);
  await db.insert(aiChatThreads).values({
    id: THREAD_A,
    orgId: ORG_A,
    userId: "u1",
    title: "T",
    messagesJson: "[]",
  });
});
afterAll(async () => {
  await teardown();
});

describe("proposal table", () => {
  it("points at organisation, user and the thread of the same organisation", () => {
    const fks = getTableConfig(proposals).foreignKeys.map((fk) => [
      fk.reference().columns.map((c) => c.name),
      getTableName(fk.reference().foreignTable),
    ]);
    expect(fks).toHaveLength(3);
    expect(fks).toContainEqual([["org_id", "thread_id"], "ai_chat_thread"]);
    expect(fks).toContainEqual([["org_id"], "organisation"]);
    expect(fks).toContainEqual([["user_id"], "user"]);
  });

  it("starts pending at revision 1", async () => {
    const [r] = await db.insert(proposals).values(row()).returning();
    expect(r).toMatchObject({
      status: "pending",
      revision: 1,
      decidedBy: null,
    });
  });

  it("a thread of another organisation is refused", async () => {
    expect(
      await code(
        db.insert(proposals).values(row({ orgId: ORG_B, threadId: THREAD_A })),
      ),
    ).toBe("23503");
  });

  it("goes with its thread, and with its organisation", async () => {
    await db
      .insert(proposals)
      .values(row({ threadId: THREAD_A, capability: "gone-thread" }));
    await db.delete(aiChatThreads).where(eq(aiChatThreads.id, THREAD_A));
    expect(
      await db
        .select()
        .from(proposals)
        .where(eq(proposals.capability, "gone-thread")),
    ).toEqual([]);
    await db
      .insert(proposals)
      .values(row({ orgId: ORG_B, capability: "gone-org" }));
    await db.delete(organisations).where(eq(organisations.id, ORG_B));
    expect(
      await db
        .select()
        .from(proposals)
        .where(eq(proposals.capability, "gone-org")),
    ).toEqual([]);
  });

  it.each([
    ["an unknown status", { status: "approved" }],
    ["an unknown decider", { decidedBy: "model" }],
    ["the web as channel", { channel: "web" }],
    ["a user as actor", { actorKind: "user" }],
    ["a note over 500 characters", { note: "x".repeat(501) }],
    [
      "input and diff over 32 KB",
      { input: { t: "x".repeat(20000) }, diff: { t: "x".repeat(13000) } },
    ],
    ["an edited input over 32 KB", { editedInput: { t: "x".repeat(33000) } }],
    [
      "an edited input and diff over 32 KB",
      { editedInput: { t: "x".repeat(20000) }, diff: { t: "x".repeat(13000) } },
    ],
    ["a decided row without a time", { status: "done" }],
    ["a pending row with a decision time", { decidedAt: new Date() }],
    ["an error over 500 characters", { error: "x".repeat(501) }],
    ["a negative revision", { revision: -1 }],
    ["the agent channel with an MCP actor", { actorKind: "mcp_client" }],
    ["the agent channel with a client id", { mcpClientId: "c1" }],
    [
      "the MCP channel with an agent actor",
      { channel: "mcp", mcpClientId: "c1" },
    ],
    [
      "the MCP channel without a client id",
      { channel: "mcp", actorKind: "mcp_client" },
    ],
    [
      "the MCP channel with a thread",
      {
        channel: "mcp",
        actorKind: "mcp_client",
        mcpClientId: "c1",
        threadId: THREAD_A,
      },
    ],
  ])("refuses %s", async (_n, over) => {
    expect(await code(db.insert(proposals).values(row(over)))).toBe("23514");
  });

  it("keeps a decided row with its time, an MCP row with its client and revision 0", async () => {
    await db.insert(proposals).values(
      row({
        status: "rejected",
        decidedAt: new Date(),
        error: "x".repeat(500),
      }),
    );
    await db
      .insert(proposals)
      .values(
        row({ channel: "mcp", actorKind: "mcp_client", mcpClientId: "c1" }),
      );
    await db.insert(proposals).values(row({ revision: 0 }));
    const kept = await db
      .select({ revision: proposals.revision, status: proposals.status })
      .from(proposals)
      .where(eq(proposals.orgId, ORG_A));
    expect(kept.some((r) => r.status === "rejected")).toBe(true);
    expect(kept.some((r) => r.revision === 0)).toBe(true);
  });

  it("has an index that starts with user_id", () => {
    const first = getTableConfig(proposals).indexes.map(
      (i) =>
        i.config.columns[0] && (i.config.columns[0] as { name: string }).name,
    );
    expect(first).toContain("user_id");
  });

  it("keeps a note of 500 characters and input plus diff just under 32 KB", async () => {
    const [big] = await db
      .insert(proposals)
      .values(
        row({
          note: "x".repeat(500),
          input: { t: "x".repeat(32000) },
          diff: {},
        }),
      )
      .returning({ id: proposals.id, note: proposals.note });
    expect(big?.note).toHaveLength(500);
  });
});
