import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { eq, sql } from "drizzle-orm";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  oauthClient,
  oauthConsent,
  organisations,
  proposals,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, registry, runProposal } from "@/lib/capabilities";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
const ORG2 = "22222222-2222-4222-8222-222222222222";
const USER2 = "44444444-4444-4444-8444-444444444444";
const ONE = "https://one.example.test/client.json";
const TWO = "https://two.example.test/client.json";
const now = new Date("2026-07-15T12:00:00Z");

let db: Db;
let teardown: () => Promise<void>;
const ids: Record<string, string> = {};

async function seed(
  key: string,
  over: Partial<typeof proposals.$inferInsert> = {},
) {
  const [row] = await db
    .insert(proposals)
    .values({
      orgId: ORG,
      userId: USER,
      channel: "mcp",
      actorKind: "mcp_client",
      mcpClientId: ONE,
      capability: "update_contact",
      input: { id: "99999999-9999-4999-8999-999999999999", city: "Patras" },
      diff: { city: { before: "Athens", after: "Patras" } },
      expiresAt: new Date(Date.now() + 86_400_000),
      ...(over.status && over.status !== "pending"
        ? { decidedAt: new Date(), decidedBy: "user" }
        : {}),
      ...over,
    })
    .returning({ id: proposals.id });
  ids[key] = row.id;
}
const statusOf = async (key: string) =>
  (await db.select().from(proposals).where(eq(proposals.id, ids[key])))[0]
    .status;

beforeAll(async () => {
  vi.stubEnv("FEATURE_MCP", "on");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://opentab.example.test");
  ({ db, teardown } = await setupDb());
  await db
    .insert(organisations)
    .values(
      testOrg({ id: ORG2, name: "Two", slug: "two", defaultCurrency: "EUR" }),
    );
  await db
    .insert(users)
    .values({ id: USER2, email: "u2@example.test", name: "u2" });
  for (const [i, clientId] of [ONE, TWO].entries()) {
    await db.insert(oauthClient).values({
      id: `c${i}`,
      clientId,
      name: "App",
      redirectUris: ["https://app.example.test/cb"],
    });
  }
  for (const [userId, clientId] of [
    [USER, ONE],
    [USER, TWO],
    [USER2, ONE],
  ]) {
    await db.insert(oauthConsent).values({
      id: `consent-${userId}-${clientId}`,
      clientId,
      userId,
      scopes: ["mcp:read"],
      createdAt: now,
      updatedAt: now,
    });
  }
  await seed("open1");
  await seed("open2");
  await seed("done", { status: "done" });
  await seed("otherApp", { mcpClientId: TWO });
  await seed("otherUser", { userId: USER2, orgId: ORG2 });
  await seed("sameOrgUser", { userId: USER2 });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await teardown();
});
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

describe("disconnecting an app, as the runtime role", () => {
  it("withdraws that app's open suggestions of this user, and nothing else", async () => {
    const r = await execute(
      "disconnect_connected_app",
      { id: ONE },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    await resetRole(db as unknown as TestDatabase);
    expect(await statusOf("open1")).toBe("withdrawn");
    expect(await statusOf("open2")).toBe("withdrawn");
    // Decided stays decided; another app, and another user of the same app, stay open.
    expect(await statusOf("done")).toBe("done");
    expect(await statusOf("otherApp")).toBe("pending");
    expect(await statusOf("otherUser")).toBe("pending");
    expect(await statusOf("sameOrgUser")).toBe("pending");
    // The consent went in the same call.
    const left = await db
      .select()
      .from(oauthConsent)
      .where(eq(oauthConsent.clientId, ONE));
    expect(left.map((c) => c.userId)).toEqual([USER2]);
  });

  it("approving a withdrawn suggestion afterwards writes nothing", async () => {
    const r = await runProposal(ctxFor(db), { id: ids.open1, revision: 1 });
    expect(r.status).toBe("closed");
    await resetRole(db as unknown as TestDatabase);
    expect(await statusOf("open1")).toBe("withdrawn");
  });
});

describe("a failed withdrawal", () => {
  it("rolls the whole disconnect back: the consent stays", async () => {
    await resetRole(db as unknown as TestDatabase);
    await db.execute(sql`
      create function refuse_withdrawal() returns trigger as $$
      begin raise exception 'refused'; end $$ language plpgsql`);
    await db.execute(sql`
      create trigger refuse_withdrawal before update on proposal
      for each row execute function refuse_withdrawal()`);
    await asRole(db as unknown as TestDatabase, "opentab_app");
    const r = await execute(
      "disconnect_connected_app",
      { id: TWO },
      ctxFor(db),
    );
    expect(r.ok).toBe(false);
    await resetRole(db as unknown as TestDatabase);
    await db.execute(sql`drop trigger refuse_withdrawal on proposal`);
    expect(await statusOf("otherApp")).toBe("pending");
    const consent = await db
      .select()
      .from(oauthConsent)
      .where(eq(oauthConsent.clientId, TWO));
    expect(consent).toHaveLength(1);
  });
});
