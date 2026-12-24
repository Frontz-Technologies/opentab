/**
 * A failed query on a real PostgreSQL, through postgres.js (what the app and the worker use):
 * the error is a `QueryError` with no value, however the query was run. Runs only when
 * TENANCY_PG=1 and DATABASE_URL names a migrated database; CI runs it in the "Real Postgres
 * tests" step and fails it there when TENANCY_PG is missing. It works in tables of its own.
 */
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { date, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createDb } from "@opentab/db";
import { QueryError } from "@opentab/db/query-error";
import { contacts } from "@opentab/db/schema";

const enabled = process.env.TENANCY_PG === "1";
const id = randomUUID().slice(0, 8).replace(/-/g, "");

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG is required in CI");
});

const T = `qerr_pg_t_${id}`;
const PARENT = `qerr_pg_parent_${id}`;
const CHILD = `qerr_pg_child_${id}`;
const rows = pgTable(T, {
  email: text("email"),
  born: date("born"),
});
const child = pgTable(CHILD, { parentId: uuid("parent_id") });

// Invented values: none may be in an error.
const EMAIL = `zephyrine.${id}@invented.example`;
const BAD_DATE = `31st of Zephyrine ${id}`;
const BAD_UUID = `quokka-${id}`;
const SECRETS = [EMAIL, BAD_DATE, BAD_UUID];

const shown = (err: unknown) => inspect(err, { showHidden: true });
const failure = (run: () => Promise<unknown>): Promise<unknown> =>
  run().then(
    () => {
      throw new Error("the query should have failed");
    },
    (err: unknown) => err,
  );

describe.skipIf(!enabled)("a failed query on PostgreSQL", () => {
  let db: ReturnType<typeof createDb>;

  /** The error is a QueryError with the code, and no secret in it, however deep one looks. */
  async function expectClean(run: () => Promise<unknown>, code: string) {
    const err = await failure(run);
    expect(err).toBeInstanceOf(QueryError);
    expect((err as QueryError).code).toBe(code);
    expect((err as QueryError).cause).toBeUndefined();
    for (const secret of SECRETS) expect(shown(err)).not.toContain(secret);
    return err as QueryError;
  }

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL!, { max: 2 });
    await db.execute(
      sql.raw(
        `create table ${T} (email text unique, born date, amount int check (amount > 0))`,
      ),
    );
    await db.execute(sql.raw(`create table ${PARENT} (id uuid primary key)`));
    await db.execute(
      sql.raw(
        `create table ${CHILD} (parent_id uuid references ${PARENT}(id) deferrable initially deferred)`,
      ),
    );
    await db.insert(rows).values({ email: EMAIL });
  });

  afterAll(async () => {
    for (const table of [CHILD, PARENT, T]) {
      await db.execute(sql.raw(`drop table if exists ${table}`));
    }
    await db.$client.end();
  });

  const unique = () => db.insert(rows).values({ email: EMAIL });
  const badDate = () => db.insert(rows).values({ born: BAD_DATE });
  const badUuid = () =>
    db.query.contacts.findFirst({
      where: sql`${BAD_UUID}::uuid = ${contacts.id}`,
    });

  it("unique, check and bad-date errors outside a transaction", async () => {
    const err = await expectClean(unique, "23505");
    expect(err.constraint).toBe(`${T}_email_key`);
    expect(err.operation).toBe(`insert ${T}`);
    await expectClean(
      () => db.execute(sql`insert into ${sql.raw(T)} (amount) values (${-5})`),
      "23514",
    );
    await expectClean(badDate, "22007");
  });

  it("db.query, $count, execute and a prepared statement", async () => {
    await expectClean(badUuid, "22P02");
    await expectClean(
      () => db.$count(contacts, sql`${BAD_UUID}::uuid = ${contacts.id}`),
      "22P02",
    );
    await expectClean(() => db.execute(sql`select ${BAD_DATE}::date`), "22007");
    const prepared = db
      .select()
      .from(rows)
      .where(eq(rows.born, sql.placeholder("d")))
      .prepare(`qerr_${id}`);
    await expectClean(() => prepared.execute({ d: BAD_DATE }), "22007");
  });

  it("the same inside a transaction and a savepoint", async () => {
    await db.transaction(async (tx) => {
      await expectClean(
        () =>
          tx.transaction(
            async (inner) =>
              void (await inner.insert(rows).values({ email: EMAIL })),
          ),
        "23505",
      );
      await expectClean(
        () =>
          tx.transaction(async (inner) =>
            inner.transaction(
              async (deep) =>
                void (await deep.insert(rows).values({ born: BAD_DATE })),
            ),
          ),
        "22007",
      );
      // The caught savepoint errors did not end the transaction.
      await tx.execute(sql`select 1`);
    });
    await expectClean(
      () =>
        db.transaction(async (tx) => {
          await tx.query.contacts.findFirst({
            where: sql`${BAD_UUID}::uuid = ${contacts.id}`,
          });
        }),
      "22P02",
    );
  });

  it("a failed commit", async () => {
    const missing = randomUUID();
    const err = await expectClean(
      () =>
        db.transaction(
          async (tx) =>
            void (await tx.insert(child).values({ parentId: missing })),
        ),
      "23503",
    );
    expect(shown(err)).not.toContain(missing);
  });

  it("an error swallowed in the transaction", async () => {
    const err = await expectClean(
      () =>
        db.transaction(async (tx) => {
          await tx
            .insert(rows)
            .values({ email: EMAIL })
            .catch(() => undefined);
        }),
      "23505",
    );
    // The swallowed error is the driver's own: it keeps its statement in `query`.
    expect(err.operation).toBe(`insert ${T}`);
  });

  it("a write in a read-only transaction", async () => {
    await expectClean(
      () =>
        db.transaction(
          async (tx) =>
            void (await tx
              .insert(rows)
              .values({ email: `other.${id}@invented.example` })),
          { accessMode: "read only" },
        ),
      "25006",
    );
  });

  it("an app error leaves a transaction as the same instance, also with a QueryError as its cause", async () => {
    const plain = new TypeError("own");
    await expect(
      db.transaction(async () => {
        throw plain;
      }),
    ).rejects.toBe(plain);
    const cause = await failure(unique);
    const wrapped = new Error("save failed", { cause });
    await expect(
      db.transaction(async (tx) =>
        tx.transaction(async () => {
          throw wrapped;
        }),
      ),
    ).rejects.toBe(wrapped);
    expect(wrapped.cause).toBe(cause);
    const rollback = await failure(() =>
      db.transaction(async (tx) => tx.rollback()),
    );
    expect((rollback as Error).message).toBe("Rollback");
  });
});
