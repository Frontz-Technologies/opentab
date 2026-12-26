import { randomBytes } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const m = vi.hoisted(() => {
  const make = (kind: string) => ({
    kind,
    label: kind,
    publicFields: [] as string[],
    configSchema: undefined as unknown,
    validateCredentials: vi.fn(),
    onCredentialsSaved: vi.fn(),
    onCredentialsRemoved: vi.fn(),
  });
  return {
    plain: make("plain"),
    tenantOpen: [] as (boolean | undefined)[],
  };
});

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { revalidatePath } from "next/cache";
vi.mock("@/lib/country", async (orig) => {
  const real = await orig<typeof import("@/lib/country")>();
  return {
    ...real,
    getCountryProvider: (code: string | null) => {
      const provider = real.getCountryProvider(code);
      return code === "GR"
        ? { ...provider, integrations: [...provider.integrations, m.plain] }
        : provider;
    },
  };
});

import { z } from "zod";
import type { Db } from "@opentab/db";
import {
  auditEvents,
  countryIntegrationCredentials,
  idempotencyKeys,
} from "@opentab/db/schema";
import {
  buildContext,
  createExecutor,
  registry,
  registerCapabilityTools,
} from "@/lib/capabilities";
import { offeredCapabilities } from "@/lib/capabilities/tools/catalogue";
import { currentTenant } from "@/lib/tenancy";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";

m.plain.configSchema = z.object({ token: z.string().min(1) });
m.plain.validateCredentials.mockImplementation(async () => {
  m.tenantOpen.push(currentTenant() !== undefined);
  return { ok: true };
});

const execute = createExecutor(registry);
const SECRET = `secret-${randomBytes(6).toString("hex")}`;
const NAMES = [
  "save_integration_credentials",
  "test_integration_connection",
  "delete_integration_credentials",
] as const;

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.BETTER_AUTH_SECRET = "test-secret";
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(countryIntegrationCredentials);
  await db.delete(auditEvents);
  await db.delete(idempotencyKeys);
  m.tenantOpen.length = 0;
  m.plain.onCredentialsSaved.mockReset();
  m.plain.onCredentialsRemoved.mockReset();
});

/** A valid input for each capability. */
function inputFor(name: (typeof NAMES)[number], slug: string) {
  if (name === "save_integration_credentials") {
    return { slug, values: { token: SECRET } };
  }
  return { slug };
}

const credentials = () => db.select().from(countryIntegrationCredentials);
const code = (r: { ok: boolean; error?: { code: string } }) => r.error?.code;

/** Everything written to the console while `fn` runs. */
async function logged(fn: () => Promise<unknown>) {
  const lines: string[] = [];
  const grab = (...args: unknown[]) => void lines.push(args.join(" "));
  const spies = (["log", "info", "warn", "error"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(grab),
  );
  try {
    await fn();
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
  return lines.join("\n");
}

describe("saving, testing and deleting a login", () => {
  it("stores the generic login encrypted, then runs its hook after the commit", async () => {
    const r = await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db),
    );
    expect(r).toEqual({ ok: true, data: { ok: true } });
    const [row] = await credentials();
    expect(row.kind).toBe("plain");
    expect(JSON.stringify(row.configJson)).not.toContain(SECRET);
    expect(m.plain.onCredentialsSaved).toHaveBeenCalledWith(ORG);
  });

  it("refuses a login the integration's schema rejects, and stores nothing", async () => {
    const r = await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: "" } },
      ctxFor(db),
    );
    expect(code(r as never)).toBe("invalid_input");
    expect(
      (r as { error: { issues: { path: string }[] } }).error.issues[0].path,
    ).toBe("token");
    expect(await credentials()).toEqual([]);
    expect(m.plain.onCredentialsSaved).not.toHaveBeenCalled();
  });

  it("serves no integration that has its own page", async () => {
    for (const name of [
      "save_integration_credentials",
      "test_integration_connection",
      "delete_integration_credentials",
    ] as const) {
      const r = await execute(name, inputFor(name, "mydata"), ctxFor(db));
      expect(code(r as never), name).toBe("not_found");
    }
    expect(await credentials()).toEqual([]);
  });

  it("tests the generic login and stores the time, throttling a second test", async () => {
    await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db),
    );
    const first = await execute(
      "test_integration_connection",
      { slug: "plain" },
      ctxFor(db),
    );
    expect(first.ok).toBe(true);
    expect(m.plain.validateCredentials).toHaveBeenCalledWith(
      { token: SECRET },
      { orgId: ORG },
    );
    const [row] = await credentials();
    expect(row.lastValidatedAt).toEqual(new Date("2026-07-15T12:00:00Z"));
    await db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date() });
    m.plain.validateCredentials.mockClear();
    const second = await execute(
      "test_integration_connection",
      { slug: "plain" },
      ctxFor(db),
    );
    expect(second).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(m.plain.validateCredentials).not.toHaveBeenCalled();
  });

  it("deletes the login and runs the removal hook", async () => {
    await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db),
    );
    const r = await execute(
      "delete_integration_credentials",
      { slug: "plain" },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect(await credentials()).toEqual([]);
    expect(m.plain.onCredentialsRemoved).toHaveBeenCalledWith(ORG);
  });
});

describe("the service check", () => {
  it("runs with no transaction open", async () => {
    await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db),
    );
    await execute("test_integration_connection", { slug: "plain" }, ctxFor(db));
    expect(m.tenantOpen).toEqual([false]);
  });
});

describe("a failed check", () => {
  const reasonOf = (r: unknown) =>
    (
      r as { error: { issues: { path: string; message: string }[] } }
    ).error.issues.find((i) => i.path === "reason")?.message;
  const test = () =>
    execute("test_integration_connection", { slug: "plain" }, ctxFor(db));
  const saved = () =>
    execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db),
    );

  it.each([
    ["invalid_credentials", "invalid_credentials"],
    ["unreachable", "unreachable"],
    ["service_error", "service_error"],
    [`rejected ${SECRET}`, "check_failed"],
  ])("answers %s with the reason %s", async (said, reason) => {
    await saved();
    m.plain.validateCredentials.mockResolvedValueOnce({
      ok: false,
      errors: [said],
    });
    const r = await test();
    expect(r).toMatchObject({ ok: false, error: { code: "external_failed" } });
    expect(reasonOf(r)).toBe(reason);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it("answers a stored login that cannot be read with decrypt_failed, and never calls the service", async () => {
    await saved();
    await db
      .update(countryIntegrationCredentials)
      .set({ configJson: { token: "bad:text:here" } });
    m.plain.validateCredentials.mockClear();
    const r = await test();
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(reasonOf(r)).toBe("decrypt_failed");
    expect(m.plain.validateCredentials).not.toHaveBeenCalled();
  });

  it("answers a second test too soon with the reason and the wait in seconds", async () => {
    await saved();
    await db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date(Date.now() - 5_000) });
    const r = await test();
    expect(r).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(reasonOf(r)).toBe("too_soon");
    const wait = (
      r as { error: { issues: { path: string; message: string }[] } }
    ).error.issues.find((i) => i.path === "wait");
    expect(Number(wait?.message)).toBeGreaterThan(0);
    expect(Number(wait?.message)).toBeLessThanOrEqual(10);
  });

  it("marks only the tested login as checked", async () => {
    await saved();
    m.plain.validateCredentials.mockImplementationOnce(async () => {
      await db
        .update(countryIntegrationCredentials)
        .set({ configJson: { token: "changed-meanwhile" } });
      return { ok: true };
    });
    expect((await test()).ok).toBe(true);
    const [row] = await credentials();
    expect(row.lastValidatedAt).toBeNull();
  });
});

describe("saving again", () => {
  const input = { slug: "plain", values: { token: SECRET } };

  it("forgets the time of the last good test", async () => {
    await execute("save_integration_credentials", input, ctxFor(db));
    await db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date("2026-01-01T00:00:00Z") });
    await execute("save_integration_credentials", input, ctxFor(db));
    expect((await credentials())[0].lastValidatedAt).toBeNull();
  });

  it("runs the save hook with no transaction open", async () => {
    m.plain.onCredentialsSaved.mockImplementation(() => {
      m.tenantOpen.push(currentTenant() !== undefined);
    });
    await execute("save_integration_credentials", input, ctxFor(db));
    expect(m.tenantOpen).toEqual([false]);
  });

  it("refreshes the page of the integration after a save and a delete", async () => {
    vi.mocked(revalidatePath).mockClear();
    await execute("save_integration_credentials", input, ctxFor(db));
    await execute(
      "delete_integration_credentials",
      { slug: "plain" },
      ctxFor(db),
    );
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([
      ["/settings/integrations/plain"],
      ["/settings/integrations/plain"],
    ]);
  });
});

describe("the secret", () => {
  const save = (key = "key-generic") =>
    execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db, { idempotencyKey: key }),
    );

  it("is in no log line, also when the save and the test fail", async () => {
    const text = await logged(async () => {
      await save();
      await execute(
        "save_integration_credentials",
        { slug: "plain", values: { token: "" }, extra: SECRET },
        ctxFor(db),
      );
      m.plain.validateCredentials.mockResolvedValueOnce({
        ok: false,
        errors: [`rejected token ${SECRET}`],
      });
      await execute(
        "test_integration_connection",
        { slug: "plain" },
        ctxFor(db),
      );
      await execute(
        "delete_integration_credentials",
        { slug: "plain" },
        ctxFor(db, { role: "member" }),
      );
    });
    expect(text).not.toBe("");
    expect(text).not.toContain(SECRET);
  });

  it("is in no audit row, and the row keeps no hash of it", async () => {
    await save();
    const rows = await db.select().from(auditEvents);
    expect(rows.map((r) => r.capability)).toEqual([
      "save_integration_credentials",
    ]);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    expect(rows.every((r) => r.inputHash === null)).toBe(true);
  });

  it("is in no stored idempotency answer, and a replay gives the same plain answer", async () => {
    const first = await save();
    const keys = await db.select().from(idempotencyKeys);
    expect(keys).toHaveLength(1);
    expect(JSON.stringify(keys)).not.toContain(SECRET);
    const again = await save();
    expect(again).toEqual({ ...first, replayed: true });
    expect(JSON.stringify(again)).not.toContain(SECRET);
    expect(await db.select().from(auditEvents)).toHaveLength(1);
  });

  it("is in no error: not a refusal, not a failed input, not a service that echoes it", async () => {
    const refused = await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db, { role: "member" }),
    );
    const bad = await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET }, extra: SECRET },
      ctxFor(db),
    );
    await save();
    m.plain.validateCredentials.mockResolvedValueOnce({
      ok: false,
      errors: [`rejected token ${SECRET}`, "try later"],
    });
    const echoed = await execute(
      "test_integration_connection",
      { slug: "plain" },
      ctxFor(db),
    );
    expect(code(refused as never)).toBe("forbidden");
    expect(code(bad as never)).toBe("invalid_input");
    expect(echoed).toMatchObject({
      ok: false,
      error: {
        code: "external_failed",
        message: "The service did not accept the login.",
      },
    });
    for (const r of [refused, bad, echoed]) {
      expect(JSON.stringify(r)).not.toContain(SECRET);
    }
  });

  it("is in no log, audit row, result or stored answer when a service echoes it as text or as digits", async () => {
    const digits = "4829105736";
    const keyed = (token: string, key: string) =>
      execute(
        "save_integration_credentials",
        { slug: "plain", values: { token } },
        ctxFor(db, { idempotencyKey: key }),
      );
    let result: unknown;
    const text = await logged(async () => {
      await keyed(digits, "key-digits");
      m.plain.validateCredentials.mockResolvedValueOnce({
        ok: false,
        errors: [`HTTP 401 for key ${digits}`, `token=${SECRET}`],
      });
      result = await execute(
        "test_integration_connection",
        { slug: "plain" },
        ctxFor(db),
      );
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "external_failed", issues: [{ message: "check_failed" }] },
    });
    const everything =
      text +
      JSON.stringify([
        result,
        await db.select().from(auditEvents),
        await db.select().from(idempotencyKeys),
      ]);
    for (const secret of [digits, SECRET, "HTTP 401"]) {
      expect(everything).not.toContain(secret);
    }
  });
});

describe("the shared demo account", () => {
  const asDemo = () => {
    const ctx = ctxFor(db);
    return { ...ctx, principal: { ...ctx.principal, demo: true } };
  };

  it.each(["save_integration_credentials", "test_integration_connection"])(
    "is refused %s: no row, no service call, no hook",
    async (name) => {
      const r = await execute(
        name,
        { slug: "plain", values: { token: SECRET } },
        asDemo(),
      );
      expect(r).toMatchObject({
        ok: false,
        error: {
          code: "forbidden",
          issues: [{ path: "reason", message: "demo" }],
        },
      });
      expect(await credentials()).toHaveLength(0);
      expect(m.plain.validateCredentials).not.toHaveBeenCalled();
      expect(m.plain.onCredentialsSaved).not.toHaveBeenCalled();
    },
  );
});

describe("web only", () => {
  const mcp = buildContext({
    principal: { orgId: ORG, userId: USER, role: "owner", demo: false },
    channel: "mcp",
    countryCode: "GR",
    baseCurrency: "EUR",
    locale: "en",
    db: {} as Db,
  });

  it("lists every one of them for the web alone, and every write as R3", () => {
    for (const name of NAMES) {
      const def = registry.get(name)!;
      expect([...def.surfaces], name).toEqual(["web"]);
      if (def.effect === "write") expect(def.risk, name).toBe("R3");
    }
  });

  it("offers none of them to the assistant or to MCP", () => {
    const agent = ctxFor(db, { channel: "agent" });
    const offered = offeredCapabilities(agent).map((c) => c.name);
    const registered: string[] = [];
    registerCapabilityTools(
      { registerTool: (n: string) => void registered.push(n) } as never,
      mcp,
    );
    for (const name of NAMES) {
      expect(offered).not.toContain(name);
      expect(registered).not.toContain(name);
    }
  });

  it("refuses each on the agent and MCP channels, and writes nothing", async () => {
    for (const channel of ["agent", "mcp"] as const) {
      for (const name of NAMES) {
        const r = await execute(
          name,
          inputFor(name, "plain"),
          ctxFor(db, { channel }),
        );
        expect(r.ok, `${name} ${channel}`).toBe(false);
        expect(code(r as never), `${name} ${channel}`).toMatch(
          /^(unavailable|forbidden)$/,
        );
      }
    }
    expect(await credentials()).toEqual([]);
    const audit = await db.select().from(auditEvents);
    expect(audit.some((a) => a.outcome === "ok")).toBe(false);
  });
});

describe("the roles", () => {
  it("refuses a member and an accountant on every capability, and the only row is the audit row", async () => {
    await execute(
      "save_integration_credentials",
      { slug: "plain", values: { token: SECRET } },
      ctxFor(db),
    );
    await db.delete(auditEvents);
    const before = await credentials();
    for (const role of ["member", "accountant"] as const) {
      for (const name of NAMES) {
        const r = await execute(
          name,
          inputFor(name, "plain"),
          ctxFor(db, { role }),
        );
        expect(code(r as never), `${name} ${role}`).toBe("forbidden");
      }
    }
    expect(await credentials()).toEqual(before);
    const audit = await db.select().from(auditEvents);
    expect(audit.map((a) => [a.capability, a.outcome]).sort()).toEqual([
      ["delete_integration_credentials", "forbidden"],
      ["delete_integration_credentials", "forbidden"],
      ["save_integration_credentials", "forbidden"],
      ["save_integration_credentials", "forbidden"],
    ]);
    expect(m.plain.onCredentialsSaved).toHaveBeenCalledTimes(1);
  });
});
