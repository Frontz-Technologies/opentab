import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { orgMemberships, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createExecutor, registry } from "@/lib/capabilities";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import {
  DEMO_LIMITS,
  DEMO_REASON,
  demoRefusal,
  isRefusedInDemo,
} from "@/lib/permissions";
import { DEMO_USER } from "@/lib/demo/data-pool";
import { contextForMcp } from "@/lib/capabilities";
import { ctxFor } from "./helpers/capability-fixtures";
import { ACTIONS, API_ROUTES } from "./helpers/action-permissions";

const { holder, sendEmailMock, cookie, found } = vi.hoisted(() => ({
  holder: { db: null as unknown },
  sendEmailMock: vi.fn(),
  cookie: { value: "" },
  found: { orgId: "" },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return holder.db;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.db;
  },
}));
vi.mock("@/lib/tenancy/share", () => ({
  resolveSharePackage: async () => ({ packageId: "p1", orgId: found.orgId }),
}));
vi.mock("../lib/email/transport", () => ({ sendEmail: sendEmailMock }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: cookie.value }),
}));

const PASSWORD = "other-password-123";

let teardown: () => Promise<void>;
let db: Db;
let auth: typeof import("@/lib/auth-server").auth;

async function signIn(email: string, password: string) {
  const res = await auth.api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  return new Headers({
    cookie: res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  });
}

const unnamed = (list: readonly string[]) => [...list].sort();
const asDemo = (db: Db) => {
  const ctx = ctxFor(db);
  return { ...ctx, principal: { ...ctx.principal, demo: true } };
};

describe("what the demo account cannot do", () => {
  let demoHeaders: Headers;
  let realHeaders: Headers;

  beforeAll(async () => {
    const test = await createTestDb();
    db = test.db as unknown as Db;
    holder.db = test.db;
    teardown = test.teardown;
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("FEATURE_MCP", "on");
    vi.stubEnv("EMAIL_SMTP_HOST", "smtp.example.com");
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    ({ auth } = await import("@/lib/auth-server"));
    await auth.api.signUpEmail({
      body: {
        email: DEMO_USER.email,
        name: "Demo",
        password: DEMO_USER.password,
      },
    });
    await auth.api.signUpEmail({
      body: { email: "real@example.com", name: "Real", password: PASSWORD },
    });
    demoHeaders = await signIn(DEMO_USER.email, DEMO_USER.password);
    realHeaders = await signIn("real@example.com", PASSWORD);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await teardown();
  });

  beforeEach(() => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    sendEmailMock.mockClear();
  });

  describe("every capability is on a list", () => {
    const { refused, allowed } = DEMO_LIMITS.capabilities;
    const names = registry.capabilities.map((c) => c.name);

    it("has no capability that is on neither list, and no stale name", () => {
      expect(unnamed([...refused, ...allowed])).toEqual(unnamed(names));
    });

    // A hidden capability (no surfaces yet) answers "unavailable" before the demo check.
    const offered = refused.filter(
      (n) => (registry.get(n)?.surfaces.length ?? 0) > 0,
    );

    it.each(offered)(
      "refuses %s for the demo user, with the demo reason",
      async (name) => {
        const result = await createExecutor(registry)(name, {}, asDemo(db));
        expect(result).toMatchObject({
          ok: false,
          error: {
            code: "forbidden",
            issues: [{ path: "reason", message: DEMO_REASON }],
          },
        });
      },
    );

    it.each([
      "save_integration_credentials",
      "test_integration_connection",
      "save_mydata_credentials",
      "test_mydata_connection",
      "create_accountant_share_link",
      "email_accountant_share_link",
    ])("keeps %s refused: the tax login and the share link", async (name) => {
      expect(registry.get(name)).toBeDefined();
      expect(refused).toContain(name);
      const result = await createExecutor(registry)(name, {}, asDemo(db));
      expect(result).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
    });

    it.each(refused)("does not refuse %s for another owner", async (name) => {
      const result = await createExecutor(registry)(name, {}, ctxFor(db));
      expect(result.ok === false && result.error.code).not.toBe("forbidden");
    });

    it.each(allowed)("does not refuse %s for the demo user", async (name) => {
      const result = await createExecutor(registry)(name, {}, asDemo(db));
      expect(
        result.ok === false &&
          result.error.issues?.some((i) => i.message === DEMO_REASON),
      ).not.toBe(true);
    });
  });

  describe("every server action and route handler is on a list", () => {
    const refusedNames = (entries: Record<string, unknown>) =>
      Object.values(entries).flatMap((e) => {
        const demo = (e as { demo?: unknown }).demo ?? e;
        return typeof demo === "object" && demo && "refused" in demo
          ? [(demo as { refused: string }).refused]
          : [];
      });

    it("names the refused actions exactly as the demo list does", () => {
      expect(
        unnamed([...refusedNames(ACTIONS), ...refusedNames(API_ROUTES)]),
      ).toEqual(unnamed(DEMO_LIMITS.actions.refused));
    });

    it("lists every route handler of the app", () => {
      const root = join(__dirname, "..", "app");
      const found: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) walk(path);
          else if (entry.name === "route.ts") {
            found.push(path.slice(root.length - 3).replaceAll("\\", "/"));
          }
        }
      };
      walk(root);
      expect(unnamed(Object.keys(API_ROUTES))).toEqual(unnamed(found));
    });
  });

  describe("an MCP context", () => {
    it("carries the demo mark of its user", async () => {
      const idOf = async (email: string) =>
        (await db.select().from(users).where(eq(users.email, email)))[0]!.id;
      const demo = await contextForMcp(await idOf(DEMO_USER.email), "c", db);
      const real = await contextForMcp(await idOf("real@example.com"), "c", db);
      expect(demo?.principal.demo).toBe(true);
      expect(real?.principal.demo).toBe(false);
      expect(demoRefusal(demo!.principal, "update_ai_settings")).not.toBeNull();
      expect(demoRefusal(real!.principal, "update_ai_settings")).toBeNull();
    });
  });

  describe("every auth endpoint is on a list", () => {
    const { refused, allowed } = DEMO_LIMITS.authPaths;

    it("has no endpoint that is on neither list, and no stale path", () => {
      const paths = Object.values(auth.api)
        .map((e) => (e as { path?: string }).path)
        .filter((p): p is string => typeof p === "string");
      expect(unnamed([...refused, ...allowed])).toEqual(
        unnamed([...new Set(paths)]),
      );
    });
  });

  describe("auth", () => {
    it("refuses the demo session its own settings", async () => {
      await expect(
        auth.api.changePassword({
          headers: demoHeaders,
          body: {
            currentPassword: DEMO_USER.password,
            newPassword: "x".repeat(12),
          },
        }),
      ).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        auth.api.listSessions({ headers: demoHeaders }),
      ).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        auth.api.revokeOtherSessions({ headers: demoHeaders }),
      ).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        auth.api.revokeSessions({ headers: demoHeaders }),
      ).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        auth.api.updateUser({ headers: demoHeaders, body: { name: "Mine" } }),
      ).rejects.toMatchObject({ statusCode: 403 });
      const [row] = await db
        .select()
        .from(users)
        .where(eq(users.email, DEMO_USER.email));
      expect(row!.name).toBe("Demo");
    });

    it("lets the demo session sign in and read itself, and other users do it all", async () => {
      expect(
        (await auth.api.getSession({ headers: demoHeaders }))?.user.email,
      ).toBe(DEMO_USER.email);
      expect(
        await auth.api.listSessions({ headers: realHeaders }),
      ).not.toHaveLength(0);
      await expect(
        auth.api.updateUser({ headers: realHeaders, body: { name: "Mine" } }),
      ).resolves.toBeTruthy();
    });

    it("sends no reset mail for the demo account, with the demo on", async () => {
      await auth.api.requestPasswordReset({
        body: { email: DEMO_USER.email, redirectTo: "http://localhost:3000/r" },
      });
      expect(sendEmailMock).not.toHaveBeenCalled();
      await auth.api.requestPasswordReset({
        body: {
          email: "real@example.com",
          redirectTo: "http://localhost:3000/r",
        },
      });
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("server actions that are not capabilities", () => {
    const refusedActions: readonly string[] = DEMO_LIMITS.actions.refused;
    if (refusedActions.length === 0) {
      it("has none left: every refused action is a capability", () => {
        expect(refusedActions).toEqual([]);
      });
    } else {
      it.each(refusedActions)("refuses %s for the demo user only", (name) => {
        expect(isRefusedInDemo({ demo: true }, name)).toBe(true);
        expect(isRefusedInDemo({ demo: false }, name)).toBe(false);
        expect(isRefusedInDemo({}, name)).toBe(false);
      });
    }
  });

  it("shows the demo text for a demo refusal and the permission text otherwise", () => {
    const t = (key: string) => key;
    expect(
      capabilityErrorMessage(
        {
          code: "forbidden",
          message: "x",
          issues: [{ path: "reason", message: DEMO_REASON }],
        },
        t,
      ),
    ).toBe("demoNotAvailable");
    expect(capabilityErrorMessage({ code: "forbidden", message: "x" }, t)).toBe(
      "noPermission",
    );
  });

  describe("share links of the demo organisation", () => {
    it("stop working while the demo is off", async () => {
      const { inShare } = await import("@/lib/accountant-package/share-scope");
      const [demo] = await db
        .select()
        .from(orgMemberships)
        .innerJoin(users, eq(users.id, orgMemberships.userId))
        .where(eq(users.email, DEMO_USER.email));
      const [real] = await db
        .select()
        .from(orgMemberships)
        .innerJoin(users, eq(users.id, orgMemberships.userId))
        .where(eq(users.email, "real@example.com"));
      const fn = async () => "opened";

      found.orgId = demo!.org_membership.orgId;
      expect(await inShare("h", fn)).toBe("opened");
      vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
      expect(await inShare("h", fn)).toBeNull();

      found.orgId = real!.org_membership.orgId;
      expect(await inShare("h", fn)).toBe("opened");
    });
  });
});
