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
afterEach(() => resetRole(raw));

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
      await raw.execute(sql`set role scope_nologin_member`);
      for (let i = 0; i < 2; i++) {
        expect(
          await inOrg({ orgId: ORG }, (tx) => who(tx as never), { base: db }),
        ).toBe("scope_nologin_member");
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain(
        'GRANT opentab_app TO \\"scope_nologin_member\\" WITH SET TRUE',
      );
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
