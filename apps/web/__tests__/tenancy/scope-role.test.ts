import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { sql } from "drizzle-orm";
import {
  createTestDb,
  grantAccess,
  resetRole,
  type TestDatabase,
} from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import { inOrg, inUser } from "@/lib/tenancy";

const ORG = "11111111-1111-4111-8111-111111111111";

let raw: TestDatabase;
let db: Db;
let teardown: () => Promise<void>;

async function who(ex: Pick<TestDatabase, "execute">): Promise<string> {
  const res = await ex.execute(sql`select current_user as u`);
  return (res.rows as { u: string }[])[0]!.u;
}

beforeAll(async () => {
  const test = await createTestDb();
  raw = test.db;
  db = test.db as unknown as Db;
  teardown = test.teardown;
  await raw.execute(sql`create role scope_nologin_member`);
  await raw.execute(sql`grant usage on schema public to scope_nologin_member`);
});
afterAll(() => teardown());
afterEach(async () => {
  await resetRole(raw);
  await raw.execute(sql`set session authorization postgres`);
});

describe("the role of a tenant scope", () => {
  it("runs inOrg as opentab_app and ends with the transaction", async () => {
    const login = await who(raw);
    expect(login).not.toBe("opentab_app");
    expect(
      await inOrg({ orgId: ORG }, (tx) => who(tx as never), { base: db }),
    ).toBe("opentab_app");
    expect(await who(raw)).toBe(login);
  });

  it("runs inUser and a read-only scope as opentab_app", async () => {
    expect(await inUser("u", (tx) => who(tx as never), { base: db })).toBe(
      "opentab_app",
    );
    expect(
      await inOrg({ orgId: ORG }, (tx) => who(tx as never), {
        base: db,
        readOnly: true,
      }),
    ).toBe("opentab_app");
  });

  it("leaves the login's role after a rollback", async () => {
    const login = await who(raw);
    await expect(
      inOrg(
        { orgId: ORG },
        async () => {
          throw new Error("boom");
        },
        { base: db },
      ),
    ).rejects.toThrow("boom");
    expect(await who(raw)).toBe(login);
  });

  it("keeps working, with one warning that prints the SQL, when the login cannot switch", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await raw.execute(sql`set session authorization scope_nologin_member`);
      for (let i = 0; i < 2; i++) {
        expect(
          await inOrg({ orgId: ORG }, (tx) => who(tx as never), { base: db }),
        ).toBe("scope_nologin_member");
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain(
        'GRANT opentab_app TO \\"scope_nologin_member\\" WITH INHERIT FALSE, SET TRUE;',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("judges the login, not a role set on the connection", async () => {
    // The login may switch; the role set on the session may not.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await raw.execute(sql`set role scope_nologin_member`);
      expect(
        await inOrg({ orgId: ORG }, (tx) => who(tx as never), { base: db }),
      ).toBe("opentab_app");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("sets the org, the user and the role in the one statement it sent before", async () => {
    const sent: unknown[] = [];
    const base = {
      transaction: (fn: (tx: unknown) => Promise<unknown>, config?: unknown) =>
        db.transaction(
          (tx) =>
            fn(
              new Proxy(tx, {
                get(target, prop) {
                  if (prop === "execute")
                    return (...args: unknown[]) => {
                      sent.push(args);
                      return (target.execute as (...a: unknown[]) => unknown)(
                        ...args,
                      );
                    };
                  return Reflect.get(target, prop, target);
                },
              }),
            ),
          config as never,
        ),
    } as unknown as Db;
    await inOrg({ orgId: ORG }, async () => undefined, { base });
    expect(sent).toHaveLength(1);
  });
});

describe("the role of a tenant scope when opentab_app does not exist", () => {
  let own: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    own = await createTestDb();
    await own.db.execute(sql`drop owned by opentab_app`);
    await own.db.execute(sql`drop role opentab_app`);
    await own.db.execute(sql`create role scope_plain login`);
    await own.db.execute(sql`create role scope_creator login createrole`);
  });
  afterAll(() => own.teardown());
  afterEach(() => own.db.execute(sql`set session authorization postgres`));

  const warned = async (login: string): Promise<string> => {
    // The warning is printed once per process: load a fresh module each time.
    vi.resetModules();
    const { inOrg } = await import("@/lib/tenancy");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await own.db.execute(sql.raw(`set session authorization ${login}`));
      expect(
        await inOrg({ orgId: ORG }, (tx) => who(tx as never), {
          base: own.db as unknown as Db,
        }),
      ).toBe(login);
      expect(warn).toHaveBeenCalledTimes(1);
      return String(warn.mock.calls[0]![0]);
    } finally {
      warn.mockRestore();
    }
  };

  it("prints the SQL a superuser runs when the login may not create it", async () => {
    const text = await warned("scope_plain");
    expect(text).toContain("CREATE ROLE opentab_app NOLOGIN");
    expect(text).toContain('GRANT opentab_app TO \\"scope_plain\\"');
    // The role gets its table rights from db-sync: the switch comes after it.
    const create = text.indexOf("CREATE ROLE opentab_app");
    const sync = text.indexOf("db-sync");
    const grant = text.indexOf("GRANT opentab_app");
    expect(create, "CREATE ROLE is printed").toBeGreaterThanOrEqual(0);
    expect(sync, "db-sync is printed after CREATE ROLE").toBeGreaterThan(
      create,
    );
    expect(grant, "GRANT is printed after db-sync").toBeGreaterThan(sync);
  });

  it("tells a login that may create it to run db-sync", async () => {
    const text = await warned("scope_creator");
    expect(text).toContain("Run db-sync");
  });

  it("works at every step of the printed order: CREATE ROLE, db-sync, GRANT", async () => {
    const text = await warned("scope_plain");
    const steps = [
      { name: "create", at: text.indexOf("CREATE ROLE opentab_app") },
      { name: "sync", at: text.indexOf("db-sync") },
      { name: "grant", at: text.indexOf("GRANT opentab_app") },
    ].sort((a, b) => a.at - b.at);
    const run = async (name: string) => {
      await own.db.execute(sql`set session authorization postgres`);
      if (name === "create")
        await own.db.execute(
          sql`create role opentab_app nologin nosuperuser nocreaterole nocreatedb noreplication nobypassrls`,
        );
      // db-sync, run here as the superuser: it gives the role its table rights.
      if (name === "sync") await grantAccess(own.db);
      if (name === "grant")
        await own.db.execute(
          sql`grant opentab_app to scope_plain with inherit false, set true`,
        );
    };
    // The login scope_plain: which role a scope runs as, and whether a table query in it works.
    const scope = async () => {
      await own.db.execute(sql`set session authorization scope_plain`);
      const base = own.db as unknown as Db;
      const user = await inOrg({ orgId: ORG }, (tx) => who(tx as never), {
        base,
      });
      const failure = await inOrg(
        { orgId: ORG },
        (tx) => (tx as never as Db).execute(sql`select count(*) from contact`),
        { base },
      ).then(
        () => null,
        (e: { cause?: { code?: string }; code?: string }) =>
          e.cause?.code ?? e.code ?? "error",
      );
      return { user, failure };
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(steps.map((x) => x.name)).toEqual(["create", "sync", "grant"]);
      await run("create");
      expect(await scope(), "after CREATE ROLE only").toMatchObject({
        user: "scope_plain",
      });
      await run("sync");
      expect(await scope(), "after db-sync").toMatchObject({
        user: "scope_plain",
      });
      await run("grant");
      expect(await scope(), "after GRANT").toEqual({
        user: "opentab_app",
        failure: null,
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("raises 42501 when the switch comes before db-sync (why the order matters)", async () => {
    await own.db.execute(sql`set session authorization postgres`);
    await own.db.execute(sql`drop owned by opentab_app`);
    await own.db.execute(sql`revoke opentab_app from scope_plain`);
    await own.db.execute(sql`drop role opentab_app`);
    await own.db.execute(sql`create role opentab_app nologin`);
    await own.db.execute(
      sql`grant opentab_app to scope_plain with inherit false, set true`,
    );
    await own.db.execute(sql`set session authorization scope_plain`);
    await expect(
      inOrg(
        { orgId: ORG },
        (tx) => (tx as never as Db).execute(sql`select count(*) from contact`),
        { base: own.db as unknown as Db },
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});
