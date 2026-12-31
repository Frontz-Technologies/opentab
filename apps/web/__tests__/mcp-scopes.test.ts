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
import {
  asRole,
  createTestDb,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  oauthClient,
  oauthConsent,
  organisations,
  orgMemberships,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
const { holder } = vi.hoisted(() => ({ holder: { db: null as unknown } }));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.db;
  },
}));

import { checkAccess } from "@/lib/mcp/access";
import { MCP_SCOPE, MCP_WRITE_SCOPE } from "@/lib/mcp/auth-plugins";

const ORG = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-01T10:00:00Z");
const READ = [MCP_SCOPE, "offline_access"];
const WRITE = [MCP_SCOPE, MCP_WRITE_SCOPE, "offline_access"];

let raw: TestDatabase;
let db: Db;
let teardown: () => Promise<void>;
let n = 0;

beforeAll(async () => {
  const test = await createTestDb();
  raw = test.db;
  db = test.db as unknown as Db;
  teardown = test.teardown;
  holder.db = test.db;
  await db
    .insert(organisations)
    .values(testOrg({ id: ORG, name: "a", slug: "a", defaultCurrency: "EUR" }));
  await db.insert(oauthClient).values({
    id: "c1",
    clientId: "client-1",
    redirectUris: ["http://localhost/cb"],
  });
});
afterAll(() => teardown());
beforeEach(() => asRole(raw, "opentab_app"));
afterEach(() => {
  resetRole(raw);
  vi.unstubAllEnvs();
});

/** One user with one consent row per entry of `consents`; returns its claims. */
async function connect(opts: {
  token: string[];
  consents: string[][];
  role?: "owner" | "accountant";
  demo?: boolean;
}) {
  resetRole(raw);
  const id = `u${++n}`;
  await db
    .insert(users)
    .values({ id, email: `${id}@x.test`, name: id, isDemo: !!opts.demo });
  await db
    .insert(orgMemberships)
    .values({ userId: id, orgId: ORG, role: opts.role ?? "owner" });
  for (const [i, scopes] of opts.consents.entries()) {
    await db.insert(oauthConsent).values({
      id: `${id}-${i}`,
      clientId: "client-1",
      userId: id,
      scopes,
      createdAt: NOW,
      updatedAt: NOW,
    });
  }
  asRole(raw, "opentab_app");
  return {
    sub: id,
    azp: "client-1",
    iat: NOW.getTime() / 1000 + 60,
    scope: opts.token.join(" "),
  };
}

const write = async (o: Parameters<typeof connect>[0]) => {
  const res = await checkAccess(await connect(o), db);
  if (!res.ok) throw new Error(res.reason);
  return res.canWrite;
};

describe("effective scope = token and consent", () => {
  it("is read-only for a read-only token and consent", async () => {
    expect(await write({ token: READ, consents: [READ] })).toBe(false);
  });
  it("is write when token and consent both hold it", async () => {
    expect(await write({ token: WRITE, consents: [WRITE] })).toBe(true);
  });
  it("is read-only when only the token names write (consent narrowed, old token)", async () => {
    expect(await write({ token: WRITE, consents: [READ] })).toBe(false);
  });
  it("is read-only when only the consent holds write (token minted before)", async () => {
    expect(await write({ token: READ, consents: [WRITE] })).toBe(false);
  });
  it("needs every consent row of the client to hold write", async () => {
    expect(await write({ token: WRITE, consents: [WRITE, READ] })).toBe(false);
  });
  it("is read-only for a token with no scope claim", async () => {
    const c = await connect({ token: WRITE, consents: [WRITE] });
    const res = await checkAccess({ ...c, scope: undefined }, db);
    expect(res).toMatchObject({ ok: true, canWrite: false });
  });
  it("is read-only for an accountant, even with both holding write", async () => {
    expect(
      await write({ token: WRITE, consents: [WRITE], role: "accountant" }),
    ).toBe(false);
  });
  it("is read-only for the demo account while the demo is on", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    expect(await write({ token: WRITE, consents: [WRITE], demo: true })).toBe(
      false,
    );
  });
});
