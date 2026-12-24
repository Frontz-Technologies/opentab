import { DrizzleQueryError } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { operationOf, QueryError } from "./query-error";

// Errors that name a table, column or role and never a row value.
const REASON_CODES = new Set(["42501", "42703", "42P01"]);
const SQLSTATE = /^[0-9A-Z]{5}$/;

type DriverError = {
  severity?: unknown;
  code?: unknown;
  message?: unknown;
  query?: unknown;
  constraint_name?: unknown;
  constraint?: unknown;
  column_name?: unknown;
  column?: unknown;
};

const text = (value: unknown) =>
  typeof value === "string" ? value : undefined;

/**
 * A server error as postgres.js or PGlite throws it: an `Error` with a
 * severity and a SQLSTATE. Matched by shape, as the class may be loaded twice.
 */
function isServerError(err: unknown): err is Error & DriverError {
  const { severity, code } = (err ?? {}) as DriverError;
  return (
    err instanceof Error &&
    typeof severity === "string" &&
    SQLSTATE.test(String(code))
  );
}

function build(source: unknown, sql: string | undefined): QueryError {
  const d = (source ?? {}) as DriverError;
  const code = text(d.code);
  return new QueryError({
    operation: sql ? operationOf(sql) : undefined,
    code,
    // postgres.js calls them `constraint_name` and `column_name`, PGlite `constraint` and `column`.
    constraint: text(d.constraint_name) ?? text(d.constraint),
    column: text(d.column_name) ?? text(d.column),
    reason: code && REASON_CODES.has(code) ? text(d.message) : undefined,
  });
}

/**
 * The database error itself as a `QueryError`; anything else is returned as it
 * is, so an app error that wraps one keeps its identity.
 */
function toQueryError(err: unknown): unknown {
  if (err instanceof DrizzleQueryError) return build(err.cause, err.query);
  // `transaction()` throws the bare driver error (failed commit, swallowed error).
  if (isServerError(err)) return build(err, text(err.query));
  return err;
}

async function converting<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw toQueryError(err);
  }
}

type AnyDb = PgDatabase<PgQueryResultHKT, Record<string, unknown>>;
// PGlite shares one session between a transaction and its savepoints, so wrap it once;
// postgres.js makes a session per savepoint, and each `tx` is wrapped when it is made.
const wrapped = new WeakSet<object>();

/**
 * Makes `db` throw `QueryError` for a failed query: a statement run through
 * `db`, `db.transaction` (its commit too) and every nested `tx`. It changes the
 * session `drizzle()` made, in place, as every builder of `db` holds that object.
 * Relies on `db._.session.prepareQuery`: recheck it when Drizzle is upgraded.
 */
export function withQueryErrors<T extends AnyDb>(db: T): T {
  const session = db._.session;
  if (!wrapped.has(session)) {
    wrapped.add(session);
    const prepareQuery = session.prepareQuery.bind(session);
    session.prepareQuery = ((...args: Parameters<typeof prepareQuery>) => {
      const query = prepareQuery(...args);
      const execute = query.execute.bind(query);
      query.execute = (values) => converting(() => execute(values));
      return query;
    }) as typeof prepareQuery;
  }
  if (!wrapped.has(db)) {
    wrapped.add(db);
    const run = db.transaction.bind(db);
    db.transaction = (fn, config) =>
      converting(() =>
        run((tx) => fn(withQueryErrors(tx) as typeof tx), config),
      );
  }
  return db;
}
