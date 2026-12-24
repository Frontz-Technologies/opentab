// The bare driver error that `transaction()` throws (failed commit, swallowed error) and the shapes of a driver error.
import { describe, expect, it } from "vitest";
import { inspect } from "node:util";
import { DrizzleQueryError } from "drizzle-orm";
import postgres from "postgres";
import { QueryError } from "../query-error";
import { withQueryErrors } from "../with-query-errors";

const VALUE = "Zephyrine Quokka Holdings";

/** A db whose `transaction()` throws `error`, as postgres.js does at commit. */
function failingCommit(error: unknown) {
  const db = {
    _: { session: { prepareQuery: () => ({ execute: async () => [] }) } },
    transaction: async () => {
      throw error;
    },
  };
  return withQueryErrors(db as never) as unknown as {
    transaction: () => Promise<unknown>;
  };
}

const thrown = (error: unknown) =>
  failingCommit(error)
    .transaction()
    .then(
      () => null,
      (err: unknown) => err,
    );

describe("withQueryErrors", () => {
  it("wraps a db once, however often it is called", () => {
    const db = {
      _: { session: { prepareQuery: () => ({ execute: async () => [] }) } },
      transaction: async () => undefined,
    };
    withQueryErrors(db as never);
    const { prepareQuery } = db._.session;
    const { transaction } = db;
    withQueryErrors(db as never);
    expect(db._.session.prepareQuery).toBe(prepareQuery);
    expect(db.transaction).toBe(transaction);
  });
});

describe("the error transaction() throws", () => {
  it("is a QueryError for a postgres.js error, with its operation from `query`", async () => {
    const driver = new postgres.PostgresError({
      message: `duplicate key value violates unique constraint "c_uq" Key (name)=(${VALUE})`,
      severity: "ERROR",
      code: "23505",
      constraint_name: "c_uq",
      column_name: "name",
    });
    Object.defineProperty(driver, "query", {
      value: 'insert into "contacts" ("name") values ($1)',
    });
    const err = (await thrown(driver)) as QueryError;
    expect(err).toBeInstanceOf(QueryError);
    expect(err).toMatchObject({
      code: "23505",
      constraint: "c_uq",
      column: "name",
      operation: "insert contacts",
    });
    expect(inspect(err, { showHidden: true })).not.toContain(VALUE);
  });

  it("is a QueryError for a PGlite error, which has `constraint` and no `query`", async () => {
    const driver = Object.assign(new Error(`bad ${VALUE}`), {
      severity: "ERROR",
      code: "23514",
      constraint: "c_chk",
    });
    const err = (await thrown(driver)) as QueryError;
    expect(err).toMatchObject({ code: "23514", constraint: "c_chk" });
    expect(err.operation).toBeUndefined();
    expect(inspect(err, { showHidden: true })).not.toContain(VALUE);
  });

  it("keeps a connection error, an app error and a thrown non-error as they are", async () => {
    const connection = Object.assign(new Error("connect"), {
      code: "ECONNREFUSED",
    });
    const own = new TypeError("own");
    const noCode = Object.assign(new Error("x"), { severity: "ERROR" });
    expect(await thrown(noCode)).toBe(noCode);
    expect(await thrown(connection)).toBe(connection);
    expect(await thrown(own)).toBe(own);
    expect(await thrown(undefined)).toBeUndefined();
  });

  it("is a QueryError with the code only, for a Drizzle error that has no cause", async () => {
    const err = (await thrown(
      new DrizzleQueryError("select 1", [VALUE], undefined),
    )) as QueryError;
    expect(err).toBeInstanceOf(QueryError);
    expect(err.code).toBeUndefined();
    expect(err.message).toBe("Failed query");
    expect(inspect(err, { showHidden: true })).not.toContain(VALUE);
  });
});
