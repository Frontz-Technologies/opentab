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

const m = vi.hoisted(() => ({
  schedule: vi.fn(),
  unschedule: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs", async (orig) => ({
  ...(await orig<object>()),
  scheduleIntegrationSync: m.schedule,
  unscheduleIntegrationSync: m.unschedule,
  enqueueIntegrationSync: m.enqueue,
}));

import type { Db } from "@opentab/db";
import { sql, eq } from "drizzle-orm";
import {
  auditEvents,
  countryIntegrationCredentials,
  idempotencyKeys,
  organisations,
  connectorSyncStates,
} from "@opentab/db/schema";
import {
  buildContext,
  createExecutor,
  registerCapabilityTools,
  registry,
} from "@/lib/capabilities";
import { offeredCapabilities } from "@/lib/capabilities/tools/catalogue";
import { MydataIntegration } from "@/lib/country/providers/gr/integrations/mydata";
import { currentTenant } from "@/lib/tenancy";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
const SECRET = `secret-${randomBytes(6).toString("hex")}`;
const DIGITS = "4829105736";
const form = (key = SECRET) => ({
  aadeUserId: "user1",
  subscriptionKey: key,
  environment: "sandbox",
});
const NAMES = [
  "save_mydata_credentials",
  "test_mydata_connection",
  "delete_mydata_credentials",
  "get_mydata_credentials_status",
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
  for (const f of [m.schedule, m.unschedule, m.enqueue]) {
    f.mockReset().mockResolvedValue(undefined);
  }
  vi.spyOn(MydataIntegration, "validateCredentials").mockResolvedValue({
    ok: true,
  });
});

const credentials = () => db.select().from(countryIntegrationCredentials);
const code = (r: { ok: boolean; error?: { code: string } }) => r.error?.code;
const inputFor = (name: (typeof NAMES)[number]) =>
  name === "save_mydata_credentials" ? form() : {};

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

describe("myDATA login", () => {
  it("saves, schedules the sync and reports the status without the key", async () => {
    expect(
      (await execute("save_mydata_credentials", form(), ctxFor(db))).ok,
    ).toBe(true);
    expect(m.schedule).toHaveBeenCalledWith("mydata", ORG, 4 * 60 * 60 * 1000);
    const status = await execute(
      "get_mydata_credentials_status",
      {},
      ctxFor(db, { role: "member" }),
    );
    expect(status).toMatchObject({
      ok: true,
      data: { enabled: true, aadeUserId: "user1", environment: "sandbox" },
    });
    expect(JSON.stringify(status)).not.toContain(SECRET);
  });

  it("refuses a start date in the future with a reason word, and stores nothing", async () => {
    const r = await execute(
      "save_mydata_credentials",
      { ...form(), startDate: "2999-01-01" },
      ctxFor(db),
    );
    expect(r).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: "reason", message: "start_date_invalid" }],
      },
    });
    expect(await credentials()).toEqual([]);
    expect(m.schedule).not.toHaveBeenCalled();
  });

  const reasonOf = (r: unknown) =>
    (
      r as { error: { issues: { path: string; message: string }[] } }
    ).error.issues.find((i) => i.path === "reason")?.message;

  it.each([
    ["invalid_credentials", "external_failed", "invalid_credentials"],
    ["unreachable", "external_failed", "unreachable"],
    ["service_error", "external_failed", "service_error"],
    ["decrypt_failed", "external_failed", "decrypt_failed"],
    ["HTTP 401 with the key", "external_failed", "check_failed"],
  ])(
    "a failed test that says %s gives the reason %s and keeps the time of the last good test",
    async (said, errorCode, reason) => {
      await execute("save_mydata_credentials", form(), ctxFor(db));
      vi.mocked(MydataIntegration.validateCredentials!).mockResolvedValue({
        ok: false,
        errors: [said],
      });
      const r = await execute("test_mydata_connection", {}, ctxFor(db));
      expect(r).toMatchObject({ ok: false, error: { code: errorCode } });
      expect(reasonOf(r)).toBe(reason);
      expect((await credentials())[0].lastValidatedAt).toBeNull();
    },
  );

  it("a second test within 15 seconds gets too_soon and the wait", async () => {
    await execute("save_mydata_credentials", form(), ctxFor(db));
    await db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date(Date.now() - 5_000) });
    vi.mocked(MydataIntegration.validateCredentials!).mockClear();
    const r = await execute("test_mydata_connection", {}, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(reasonOf(r)).toBe("too_soon");
    expect(MydataIntegration.validateCredentials).not.toHaveBeenCalled();
  });

  it("marks only the tested login as checked", async () => {
    await execute("save_mydata_credentials", form(), ctxFor(db));
    vi.mocked(MydataIntegration.validateCredentials!).mockImplementationOnce(
      async () => {
        await db
          .update(countryIntegrationCredentials)
          .set({ configJson: { aadeUserId: "other", environment: "sandbox" } });
        return { ok: true };
      },
    );
    expect((await execute("test_mydata_connection", {}, ctxFor(db))).ok).toBe(
      true,
    );
    expect((await credentials())[0].lastValidatedAt).toBeNull();
  });

  it("deletes the login and stops the sync", async () => {
    await execute("save_mydata_credentials", form(), ctxFor(db));
    expect(
      (await execute("delete_mydata_credentials", {}, ctxFor(db))).ok,
    ).toBe(true);
    expect(await credentials()).toEqual([]);
    expect(m.unschedule).toHaveBeenCalledWith("mydata", ORG);
  });

  it("checks the service with no transaction open", async () => {
    await execute("save_mydata_credentials", form(), ctxFor(db));
    const seen: boolean[] = [];
    vi.mocked(MydataIntegration.validateCredentials!).mockImplementation(
      async () => {
        seen.push(currentTenant() !== undefined);
        return { ok: true };
      },
    );
    await execute("test_mydata_connection", {}, ctxFor(db));
    expect(seen).toEqual([false]);
  });
});

describe("the myDATA key", () => {
  const save = (key = "key-mydata") =>
    execute(
      "save_mydata_credentials",
      form(),
      ctxFor(db, { idempotencyKey: key }),
    );

  it("is in no log, audit row, result, stored answer or tool output, also when the service echoes it", async () => {
    const results: unknown[] = [];
    const text = await logged(async () => {
      results.push(await save());
      results.push(
        await execute(
          "save_mydata_credentials",
          { ...form(DIGITS), environment: SECRET },
          ctxFor(db),
        ),
      );
      vi.mocked(MydataIntegration.validateCredentials!).mockResolvedValue({
        ok: false,
        errors: [`HTTP 401 for ${DIGITS}`, `key=${SECRET}`],
      });
      results.push(await execute("test_mydata_connection", {}, ctxFor(db)));
      results.push(
        await execute("get_mydata_credentials_status", {}, ctxFor(db)),
      );
      results.push(
        await execute(
          "save_mydata_credentials",
          form(),
          ctxFor(db, { role: "member" }),
        ),
      );
    });
    const rows = await db.select().from(auditEvents);
    expect(rows.every((r) => r.inputHash === null)).toBe(true);
    const everything =
      text +
      JSON.stringify([
        results,
        rows,
        await db.select().from(idempotencyKeys),
        await credentials(),
      ]);
    for (const secret of [SECRET, DIGITS, "HTTP 401"]) {
      expect(everything).not.toContain(secret);
    }
    expect(text).not.toBe("");
  });
});

describe("the shared demo account", () => {
  it.each(["save_mydata_credentials", "test_mydata_connection"])(
    "is refused %s: nothing stored, no sync scheduled",
    async (name) => {
      const ctx = ctxFor(db);
      const r = await execute(name, form(), {
        ...ctx,
        principal: { ...ctx.principal, demo: true },
      });
      expect(r).toMatchObject({
        ok: false,
        error: {
          code: "forbidden",
          issues: [{ path: "reason", message: "demo" }],
        },
      });
      expect(await credentials()).toEqual([]);
      expect(m.schedule).not.toHaveBeenCalled();
    },
  );
});

describe("myDATA web only, and the roles", () => {
  it("offers none of them to the assistant or MCP, and refuses them there", async () => {
    const mcp = buildContext({
      principal: { orgId: ORG, userId: USER, role: "owner", demo: false },
      channel: "mcp",
      countryCode: "GR",
      baseCurrency: "EUR",
      timeZone: "Europe/Athens",
      locale: "en",
      db: {} as Db,
    });
    const offered = offeredCapabilities(ctxFor(db, { channel: "agent" })).map(
      (c) => c.name,
    );
    const registered: string[] = [];
    registerCapabilityTools(
      { registerTool: (n: string) => void registered.push(n) } as never,
      mcp,
    );
    for (const name of NAMES) {
      const def = registry.get(name)!;
      expect([...def.surfaces], name).toEqual(["web"]);
      if (def.effect === "write") expect(def.risk, name).toBe("R3");
      expect(offered).not.toContain(name);
      expect(registered).not.toContain(name);
      for (const channel of ["agent", "mcp"] as const) {
        const r = await execute(name, inputFor(name), ctxFor(db, { channel }));
        expect(code(r as never), `${name} ${channel}`).toMatch(
          /^(unavailable|forbidden)$/,
        );
      }
    }
    expect(await credentials()).toEqual([]);
  });

  it("refuses a member on the writes and the test, with only the audit row of a refusal", async () => {
    await execute("save_mydata_credentials", form(), ctxFor(db));
    await db.delete(auditEvents);
    const before = await credentials();
    for (const name of NAMES.filter(
      (n) => n !== "get_mydata_credentials_status",
    )) {
      const r = await execute(
        name,
        inputFor(name),
        ctxFor(db, { role: "member" }),
      );
      expect(code(r as never), name).toBe("forbidden");
    }
    expect(await credentials()).toEqual(before);
    const audit = await db.select().from(auditEvents);
    expect(audit.map((a) => [a.capability, a.outcome]).sort()).toEqual([
      ["delete_mydata_credentials", "forbidden"],
      ["save_mydata_credentials", "forbidden"],
    ]);
    expect(m.schedule).toHaveBeenCalledTimes(1);
  });
});

describe("the chosen start date", () => {
  // The stored login is read back for the organisation's own country.
  beforeAll(async () => {
    await db.update(organisations).set({ countryCode: "GR" });
  });

  const save = () =>
    execute(
      "save_mydata_credentials",
      { ...form(), startDate: "2026-07-01" },
      ctxFor(db),
    );

  it("clears a stored auth error and queues a run at once", async () => {
    await db
      .insert(connectorSyncStates)
      .values({ orgId: ORG, connector: "mydata:test", lastError: "auth" });
    expect(code(await save())).toBeUndefined();
    const [state] = await db
      .select()
      .from(connectorSyncStates)
      .where(eq(connectorSyncStates.connector, "mydata:test"));
    expect(state.lastError).toBeNull();
    await vi.waitFor(() =>
      expect(m.enqueue).toHaveBeenCalledWith("mydata", ORG, "manual"),
    );
  });

  /** Every write of a sync cursor does `what` instead. */
  async function onCursorWrite(what: string, run: () => Promise<void>) {
    await db.execute(
      sql.raw(`create or replace function on_cursor() returns trigger as $$
        begin ${what}; end $$ language plpgsql`),
    );
    await db.execute(
      sql`create trigger on_cursor before update on connector_sync_state for each row execute function on_cursor()`,
    );
    try {
      await run();
    } finally {
      await db.execute(sql`drop trigger on_cursor on connector_sync_state`);
    }
  }

  it.each([
    ["cannot be written", "raise exception 'no write'", "internal"],
    ["is being changed by another run", "return null", "conflict"],
  ])("refuses the save when the date %s", async (_, what, expected) => {
    await onCursorWrite(what, async () => {
      await logged(async () => {
        expect(code(await save())).toBe(expected);
      });
    });
    expect(await credentials()).toEqual([]);
    expect(m.schedule).not.toHaveBeenCalled();
  });
});
