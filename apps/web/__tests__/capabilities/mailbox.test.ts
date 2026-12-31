import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

const seen = vi.hoisted(() => ({
  tenantOpen: undefined as boolean | undefined,
  lookupTenantOpen: undefined as boolean | undefined,
  unsafe: false,
}));
vi.mock("@/lib/net-safety", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/net-safety")>();
  const { currentTenant } = await import("@/lib/tenancy");
  return {
    ...real,
    assertPublicAddress: vi.fn(async () => {
      seen.lookupTenantOpen = currentTenant() !== undefined;
      if (seen.unsafe) throw new real.UnsafeAddressError("private");
      return { address: "93.184.216.34" };
    }),
  };
});
vi.mock("@/lib/mailbox", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/mailbox")>();
  const { currentTenant } = await import("@/lib/tenancy");
  return {
    ...real,
    testMailboxConnection: vi.fn(async () => {
      seen.tenantOpen = currentTenant() !== undefined;
      return { kind: "ok", folders: [], truncated: false } as const;
    }),
  };
});

import { eq } from "drizzle-orm";
import type { Risk, Surface } from "@/lib/capabilities";
import type { Db } from "@opentab/db";
import { mailboxAccounts } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const execute = createExecutor(registry);
const PASSWORD = "p@ss-w0rd-secret";
const form = {
  preset: "custom",
  host: "imap.acme-books.test",
  port: 993,
  security: "tls",
  username: "robot@acme-books.test",
  password: PASSWORD,
  folder: "Invoices",
  enabled: true,
  maxAgeDays: 30,
};

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  process.env.ENCRYPTION_KEY = "ab".repeat(32);
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());

describe("mailbox capabilities", () => {
  it("refuses unknown fields, and never echoes the password", async () => {
    const extra = await execute(
      "save_mailbox",
      { ...form, orgId: "x" },
      ctxFor(db),
    );
    expect(extra.ok).toBe(false);
    const saved = await execute("save_mailbox", form, ctxFor(db));
    expect(saved.ok).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(PASSWORD);
    const [row] = await db
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, ORG));
    expect(row.passwordEncrypted).not.toContain(PASSWORD);
    const bad = await execute(
      "save_mailbox",
      { ...form, host: "127.0.0.1", port: "99999", password: PASSWORD },
      ctxFor(db),
    );
    expect(JSON.stringify(bad)).not.toContain(PASSWORD);
  });

  it("takes a port as a number or a number string, nothing else", async () => {
    for (const port of [null, "", true]) {
      expect(
        (await execute("save_mailbox", { ...form, port }, ctxFor(db))).ok,
      ).toBe(false);
    }
    expect(
      (await execute("save_mailbox", { ...form, port: "993" }, ctxFor(db))).ok,
    ).toBe(true);
  });

  it("keeps the password-carrying capabilities off the agent and mcp", async () => {
    for (const name of ["save_mailbox", "test_mailbox_connection"] as const) {
      for (const channel of ["agent", "mcp"] as const) {
        const r = await execute(name, form, ctxFor(db, { channel }));
        expect(r.ok === false && r.error.code).toBe("unavailable");
      }
    }
  });

  it("tests the connection with no transaction open", async () => {
    const r = await execute(
      "test_mailbox_connection",
      {
        host: form.host,
        port: 993,
        security: "tls",
        username: "u",
        password: "",
      },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect(seen.tenantOpen).toBe(false);
  });

  it("looks the host up with no transaction open, and refuses a private one", async () => {
    seen.lookupTenantOpen = undefined;
    const ok = await execute("save_mailbox", form, ctxFor(db));
    expect(ok.ok).toBe(true);
    expect(seen.lookupTenantOpen).toBe(false);
    seen.unsafe = true;
    const refused = await execute(
      "save_mailbox",
      { ...form, host: "mail.private.test", password: "other-secret-1" },
      ctxFor(db),
    );
    seen.unsafe = false;
    expect(refused.ok).toBe(false);
    const [row] = await db
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, ORG));
    expect(row.host).toBe(form.host);
  });

  it("takes the organisation's lock before it reads the mailbox, on every save", async () => {
    const calls: string[] = [];
    const record = <T extends object>(tx: T): T =>
      new Proxy(tx, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target) as unknown;
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            const text = String(prop);
            if (text === "execute") {
              calls.push(
                JSON.stringify(args[0]).includes("pg_advisory_xact_lock")
                  ? "lock"
                  : "execute",
              );
            } else calls.push(text);
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    const recording = new Proxy(db, {
      get(target, prop) {
        if (prop === "transaction") {
          return (cb: (tx: Db) => Promise<unknown>, cfg: unknown) =>
            target.transaction(
              (tx) => cb(record(tx) as unknown as Db),
              cfg as never,
            );
        }
        return Reflect.get(target, prop, target) as unknown;
      },
    });
    for (const password of [PASSWORD, ""]) {
      calls.length = 0;
      const r = await execute(
        "save_mailbox",
        { ...form, password },
        ctxFor(recording),
      );
      expect(r.ok).toBe(true);
      const lock = calls.indexOf("lock");
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf("select")).toBeGreaterThan(lock);
    }
  });

  it("sets the risk tier and surfaces of every mailbox capability", async () => {
    const { registry } = await import("@/lib/capabilities");
    const tier = (name: string) => {
      const c = registry.get(name)!;
      return [c.risk, [...c.surfaces]] as [Risk, Surface[]];
    };
    expect(tier("set_mailbox_enabled")).toEqual(["R2", ["web", "agent"]]);
    expect(tier("delete_mailbox")).toEqual(["R3", ["web"]]);
    expect(tier("read_mailbox_now")[0]).toBe("R1");
    expect(tier("reread_mailbox_folder")[0]).toBe("R1");
  });

  it("refuses a member for every mailbox capability", async () => {
    for (const name of [
      "save_mailbox",
      "test_mailbox_connection",
      "delete_mailbox",
      "read_mailbox_now",
      "reread_mailbox_folder",
      "set_mailbox_enabled",
    ] as const) {
      const r = await execute(name, form, ctxFor(db, { role: "member" }));
      expect(r.ok === false && r.error.code).toBe("forbidden");
    }
  });

  it("disconnect deletes the row and says so once", async () => {
    const first = await execute("delete_mailbox", {}, ctxFor(db));
    expect(first.ok && (first.data as { deleted: boolean }).deleted).toBe(true);
    const second = await execute("delete_mailbox", {}, ctxFor(db));
    expect(second.ok && (second.data as { deleted: boolean }).deleted).toBe(
      false,
    );
  });
});

describe("read now with the job queue gone", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["Redis is down", "redis://127.0.0.1:1"],
    ["REDIS_URL is missing", ""],
  ])(
    "answers unavailable when %s",
    async (_, url) => {
      vi.stubEnv("REDIS_URL", url);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await execute("save_mailbox", form, ctxFor(db));
      const result = await execute("read_mailbox_now", {}, ctxFor(db));
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "unavailable",
          issues: [{ path: "reason", message: "unavailable" }],
        },
      });
      error.mockRestore();
      warn.mockRestore();
    },
    15_000,
  );
});
