// A failed query throws a QueryError that holds the operation, SQLSTATE, constraint and column, never a value.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { pgTable, text, integer, date, serial } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase } from "../test-utils";
import { QueryError } from "../query-error";

const SECRET_EMAIL = "zephyrine.quokka@invented.example";
const SECRET_DATE = "31st of Zephyrine";

const t = pgTable("qerr_t", {
  id: serial("id").primaryKey(),
  email: text("email"),
  amount: integer("amount"),
  born: date("born"),
});

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  const test = await createTestDb();
  db = test.db;
  teardown = test.teardown;
  await db.execute(
    sql.raw(
      "create table qerr_t (id serial primary key, email text unique, amount integer check (amount > 0), born date)",
    ),
  );
});

afterAll(async () => teardown());

async function failure(run: () => Promise<unknown>): Promise<QueryError> {
  const settled = await run().then(
    () => null,
    (err: unknown) => err,
  );
  if (settled === null) throw new Error("expected the query to reject");
  return settled as QueryError;
}

const shown = (err: unknown) => inspect(err, { showHidden: true });

describe("a failed query throws a QueryError that holds no value", () => {
  it("unique violation", async () => {
    await db.insert(t).values({ email: SECRET_EMAIL });
    const err = await failure(() =>
      db.insert(t).values({ email: SECRET_EMAIL }),
    );
    expect(err).toBeInstanceOf(QueryError);
    expect(err.name).toBe("QueryError");
    expect(err.code).toBe("23505");
    expect(err.constraint).toBe("qerr_t_email_key");
    expect(err.operation).toBe("insert qerr_t");
    expect(err.message).toBe(
      "Failed query (insert qerr_t 23505 qerr_t_email_key)",
    );
    expect(shown(err)).not.toContain(SECRET_EMAIL);
    expect(err.cause).toBeUndefined();
  });

  it("check violation", async () => {
    const err = await failure(() =>
      db.insert(t).values({ email: "a2@invented.example", amount: -5 }),
    );
    expect(err.code).toBe("23514");
    expect(err.constraint).toBe("qerr_t_amount_check");
    expect(shown(err)).not.toContain("a2@invented.example");
  });

  it("keeps the column of a missing value, which import sorts a row by", async () => {
    await db.execute(sql.raw("create table qerr_req (name text not null)"));
    const err = await failure(() =>
      db.execute(sql`insert into qerr_req (name) values (${null})`),
    );
    expect(err.code).toBe("23502");
    expect(err.column).toBe("name");
  });

  it("bad date", async () => {
    const err = await failure(() =>
      db.insert(t).values({ email: "a3@invented.example", born: SECRET_DATE }),
    );
    expect(err.code).toBe("22007");
    expect(shown(err)).not.toContain(SECRET_DATE);
    expect(shown(err)).not.toContain("a3@invented.example");
    expect(err.message).not.toContain("invalid input syntax");
  });

  it("names the main statement of a CTE as the operation", async () => {
    await db.insert(t).values({ email: "cte@invented.example" });
    const err = await failure(() =>
      db.execute(
        sql`with c as (select (1) as n) insert into qerr_t (email) select 'cte@invented.example' from c`,
      ),
    );
    expect(err.code).toBe("23505");
    expect(err.operation).toBe("insert qerr_t");
  });

  it("bad date in a raw statement", async () => {
    const err = await failure(() =>
      db.execute(sql`select ${SECRET_DATE}::date`),
    );
    expect(err.code).toBe("22007");
    expect(shown(err)).not.toContain(SECRET_DATE);
  });
});

describe("the server's text", () => {
  it("is kept for an undefined column and table, and holds no value", async () => {
    const column = await failure(() =>
      db.execute(
        sql`select nope_column from qerr_t where email = ${SECRET_EMAIL}`,
      ),
    );
    expect(column.code).toBe("42703");
    expect(column.reason).toMatch(/nope_column/);
    expect(shown(column)).not.toContain(SECRET_EMAIL);

    const table = await failure(() =>
      db.execute(sql`select 1 from qerr_missing where email = ${SECRET_EMAIL}`),
    );
    expect(table.code).toBe("42P01");
    expect(table.reason).toMatch(/qerr_missing/);
    expect(shown(table)).not.toContain(SECRET_EMAIL);
  });

  it("is kept for a refused permission, and holds no value", async () => {
    await db.execute(sql.raw("create role qerr_limited"));
    await db.execute(sql.raw("set role qerr_limited"));
    try {
      const err = await failure(() =>
        db.execute(sql`select * from qerr_t where email = ${SECRET_EMAIL}`),
      );
      expect(err.code).toBe("42501");
      expect(err.reason).toMatch(/permission denied/i);
      expect(shown(err)).not.toContain(SECRET_EMAIL);
    } finally {
      await db.execute(sql.raw("reset role"));
    }
  });

  it("is dropped for any other error", async () => {
    const err = await failure(() =>
      db.insert(t).values({ email: SECRET_EMAIL }),
    );
    expect(err.reason).toBeUndefined();
  });
});

describe("a transaction", () => {
  it("lets an app error leave as the same instance", async () => {
    const own = new TypeError("own");
    await expect(
      db.transaction(async () => {
        throw own;
      }),
    ).rejects.toBe(own);
  });

  it("keeps an app error that wraps a QueryError as it is", async () => {
    const cause = await failure(() =>
      db.insert(t).values({ email: SECRET_EMAIL }),
    );
    const own = new Error("save failed", { cause });
    await expect(
      db.transaction(async () => {
        throw own;
      }),
    ).rejects.toBe(own);
    expect(own.cause).toBe(cause);
  });

  it("keeps tx.rollback() as it is", async () => {
    const err = await db
      .transaction(async (tx) => tx.rollback())
      .then(
        () => null,
        (e: Error) => e,
      );
    expect(err?.message).toBe("Rollback");
    expect(err).not.toBeInstanceOf(QueryError);
  });

  it("throws a QueryError from a nested transaction, and a caught savepoint error does not end the outer one", async () => {
    await db.transaction(async (tx) => {
      const err = await failure(() =>
        tx.transaction(async (inner) => {
          await inner.insert(t).values({ email: SECRET_EMAIL });
        }),
      );
      expect(err).toBeInstanceOf(QueryError);
      expect(err.code).toBe("23505");
      expect(shown(err)).not.toContain(SECRET_EMAIL);
      await tx.insert(t).values({ email: "after.savepoint@invented.example" });
    });
    const rows = await db.execute(
      sql`select 1 from qerr_t where email = 'after.savepoint@invented.example'`,
    );
    expect(rows.rows).toHaveLength(1);
  });

  it("passes the QueryError of a savepoint through the outer transaction as the same instance", async () => {
    let caught: unknown;
    const thrown = await db
      .transaction(async (tx) => {
        try {
          await tx.transaction(async (inner) => {
            await inner.insert(t).values({ email: SECRET_EMAIL });
          });
        } catch (err) {
          caught = err;
          throw err;
        }
      })
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(caught).toBeInstanceOf(QueryError);
    expect(thrown).toBe(caught);
  });
});
