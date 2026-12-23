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

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { eq } from "drizzle-orm";
import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, registry } from "@/lib/capabilities";
import { listConnections } from "@/lib/mcp";
import { inOrg } from "@/lib/tenancy";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
const CLIENT = "https://app.example.test/client.json";
const A = "user-a";
const B = "user-b";
const now = new Date("2026-07-15T12:00:00Z");
const later = new Date("2026-08-15T12:00:00Z");

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  vi.stubEnv("FEATURE_MCP", "on");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://opentab.example.test");
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  for (const id of [A, B]) {
    await db
      .insert(users)
      .values({ id, email: `${id}@example.test`, name: id });
  }
  await db.insert(oauthClient).values({
    id: "c1",
    clientId: CLIENT,
    name: "Example app",
    redirectUris: ["https://app.example.test/cb"],
  });
  for (const id of [A, B]) {
    await db.insert(oauthConsent).values({
      id: `consent-${id}`,
      clientId: CLIENT,
      userId: id,
      scopes: ["read"],
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(oauthRefreshToken).values({
      id: `refresh-${id}`,
      token: `rt-${id}`,
      clientId: CLIENT,
      userId: id,
      scopes: ["read"],
      expiresAt: later,
      createdAt: now,
    });
    await db.insert(oauthAccessToken).values({
      id: `access-${id}`,
      token: `at-${id}`,
      clientId: CLIENT,
      userId: id,
      scopes: ["read"],
      expiresAt: later,
      createdAt: now,
    });
  }
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await teardown();
});
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

const asUser = (userId: string) => {
  const ctx = ctxFor(db);
  return { ...ctx, principal: { ...ctx.principal, userId } };
};

describe("connected apps, as the runtime role", () => {
  it("lists only the caller's apps, not another user's in the same organisation", async () => {
    const seenByA = await inOrg(
      { orgId: ORG, userId: A },
      (tx) => listConnections(tx, A),
      { base: db },
    );
    expect(seenByA).toHaveLength(1);
    const seenByB = await inOrg(
      { orgId: ORG, userId: B },
      (tx) => listConnections(tx, B),
      { base: db },
    );
    expect(seenByB).toHaveLength(1);
    expect(
      await inOrg(
        { orgId: ORG, userId: A },
        (tx) => listConnections(tx, "someone-else"),
        { base: db },
      ),
    ).toEqual([]);
  });

  it("disconnects the caller's app and leaves another user's alone", async () => {
    const r = await execute(
      "disconnect_connected_app",
      { id: CLIENT },
      asUser(A),
    );
    expect(r.ok).toBe(true);
    const left = async (
      table:
        | typeof oauthConsent
        | typeof oauthRefreshToken
        | typeof oauthAccessToken,
    ) =>
      (await db.select().from(table).where(eq(table.clientId, CLIENT))).map(
        (x) => x.userId,
      );
    expect(await left(oauthConsent)).toEqual([B]);
    expect(await left(oauthRefreshToken)).toEqual([B]);
    expect(await left(oauthAccessToken)).toEqual([B]);
  });
});
