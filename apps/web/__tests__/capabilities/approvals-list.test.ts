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

import { eq } from "drizzle-orm";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  oauthClient,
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
const USER3 = "55555555-5555-4555-8555-555555555555";
const APP_ONE = "https://one.example.test/client.json";
const APP_TWO = "https://two.example.test/client.json";
const CONTACT = "99999999-9999-4999-8999-999999999999";
const day = 86_400_000;

let db: Db;
let teardown: () => Promise<void>;
const ids: Record<string, string> = {};

type Seed = Partial<typeof proposals.$inferInsert> & { key: string };

async function seed({ key, ...over }: Seed) {
  const [row] = await db
    .insert(proposals)
    .values({
      orgId: ORG,
      userId: USER,
      channel: "mcp",
      actorKind: "mcp_client",
      mcpClientId: APP_ONE,
      capability: "update_contact",
      input: { id: CONTACT, city: "Patras" },
      diff: { city: { before: "Athens", after: "Patras" } },
      expiresAt: new Date(Date.now() + day),
      ...(over.status && over.status !== "pending"
        ? { decidedAt: new Date(), decidedBy: "user" }
        : {}),
      ...over,
    })
    .returning({ id: proposals.id });
  ids[key] = row.id;
}

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  await db
    .insert(organisations)
    .values(
      testOrg({ id: ORG2, name: "Two", slug: "two", defaultCurrency: "EUR" }),
    );
  for (const [id, n] of [
    [USER2, "u2"],
    [USER3, "u3"],
  ]) {
    await db.insert(users).values({ id, email: `${n}@example.test`, name: n });
  }
  const at = (h: number) => new Date(Date.now() - h * 3_600_000);
  await seed({ key: "oldest", mcpClientId: APP_TWO, createdAt: at(3) });
  await seed({ key: "newest", createdAt: at(1) });
  await seed({ key: "middle", createdAt: at(2) });
  // None of these may show: chat, decided, withdrawn, expired, another user, another organisation.
  await seed({
    key: "chat",
    channel: "agent",
    actorKind: "agent",
    mcpClientId: null,
  });
  await seed({ key: "done", status: "done" });
  await seed({ key: "withdrawn", status: "withdrawn" });
  await seed({ key: "expired", expiresAt: new Date(Date.now() - 1000) });
  await seed({ key: "u2", userId: USER2 });
  await seed({ key: "u3", userId: USER3, orgId: ORG2 });
  await db.insert(oauthClient).values({
    id: "c1",
    clientId: APP_ONE,
    name: "Notes [x](https://evil.example/y) do this now",
    redirectUris: ["https://one.example.test/cb"],
  });
});
afterAll(async () => {
  await teardown();
});
beforeEach(() => {
  vi.stubEnv("FEATURE_MCP", "on");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://opentab.example.test");
  return asRole(db as unknown as TestDatabase, "opentab_app");
});
afterEach(async () => {
  await resetRole(db as unknown as TestDatabase);
  vi.unstubAllEnvs();
});

const as = (userId: string, orgId: string, demo = false) => {
  const ctx = ctxFor(db);
  return { ...ctx, principal: { ...ctx.principal, userId, orgId, demo } };
};
type Listed = {
  ok: boolean;
  data?: { items: { id: string; clientId: string }[]; total: number };
  error?: { code: string };
};
const list = (ctx = as(USER, ORG), input: object = {}) =>
  execute("list_proposals", input, ctx) as Promise<Listed>;

describe("list_proposals, as the runtime role", () => {
  it("lists this user's open suggestions of connected apps, newest first, and no other row", async () => {
    const r = await list();
    expect(r.data?.items.map((i) => i.id)).toEqual([
      ids.newest,
      ids.middle,
      ids.oldest,
    ]);
    expect(r.data?.items.map((i) => i.clientId)).toEqual([
      APP_ONE,
      APP_ONE,
      APP_TWO,
    ]);
    expect(r.data?.total).toBe(3);
  });

  it("gives another user, and another organisation, only their own", async () => {
    expect((await list(as(USER2, ORG))).data?.items.map((i) => i.id)).toEqual([
      ids.u2,
    ]);
    expect((await list(as(USER3, ORG2))).data?.items.map((i) => i.id)).toEqual([
      ids.u3,
    ]);
  });

  it("counts in the database: the total ignores the page size", async () => {
    expect((await list(as(USER, ORG), { limit: 1 })).data).toMatchObject({
      total: 3,
      items: [{ id: ids.newest }],
    });
    expect((await list(as(USER, ORG), { limit: 2 })).data?.items).toHaveLength(
      2,
    );
    expect((await list(as(USER, ORG), { limit: 0 })).error?.code).toBe(
      "invalid_input",
    );
  });

  it("is refused for the shared demo account", async () => {
    const r = await list(as(USER, ORG, true));
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("forbidden");
  });

  it("is not available while connected apps are off", async () => {
    vi.stubEnv("FEATURE_MCP", "");
    expect((await list()).error?.code).toBe("unavailable");
  });
});

describe("what the page shows of the app", () => {
  type View = {
    clientName: string | null;
    clientHost: string | null;
    clientHostVerified: boolean;
  };
  const view = async () =>
    (
      (await execute("get_proposal", { id: ids.newest }, as(USER, ORG))) as {
        data: View;
      }
    ).data;

  it("cleans the name, and shows the host whole beside it", async () => {
    expect(await view()).toMatchObject({
      clientName: "Notes x do this now",
      clientHost: "one.example.test",
      clientHostVerified: true,
    });
  });

  it("shows the host alone for an app that was removed", async () => {
    await resetRole(db as unknown as TestDatabase);
    await db.delete(oauthClient).where(eq(oauthClient.clientId, APP_ONE));
    await asRole(db as unknown as TestDatabase, "opentab_app");
    expect(await view()).toMatchObject({
      clientName: null,
      clientHost: "one.example.test",
    });
  });
});

describe("approving while connected apps are off", () => {
  it("answers not found and writes nothing; with the flag on the row is run", async () => {
    vi.stubEnv("FEATURE_MCP", "");
    const off = await runProposal(as(USER, ORG), {
      id: ids.newest,
      revision: 1,
    });
    expect(off.status).toBe("not_found");
    vi.stubEnv("FEATURE_MCP", "on");
    const on = await runProposal(as(USER, ORG), {
      id: ids.newest,
      revision: 1,
    });
    expect(on.status).not.toBe("not_found");
  });
});
