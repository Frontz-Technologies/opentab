// No imports: the logger and the Sentry filter load this in every runtime.

/** A failed query without its statement or values: operation, SQLSTATE, constraint. */
export class QueryError extends Error {
  operation?: string;
  code?: string;
  constraint?: string;
  column?: string;
}

// Server texts of these classes name tables and constraints, never a value.
// Node's `ERR_*` texts can quote a value.
const NAMES_ONLY = /^(23|42|E(?!RR_)[A-Z]|CONNECT)/;

type Source = {
  query?: unknown;
  severity?: unknown;
  code?: unknown;
  message?: string;
  name?: string;
  constraint?: string;
  constraint_name?: string;
  column?: string;
  column_name?: string;
};

/** "insert contact": the verb and table of a statement. */
function operationOf(sql: string): string | undefined {
  const found =
    sql.match(/\b(insert into|update|delete from)\s+"(\w+)"/i) ??
    sql.match(/\b(select)\b[\s\S]*?\bfrom\s+"(\w+)"/i);
  return found
    ? `${found[1].split(" ")[0].toLowerCase()} ${found[2]}`
    : undefined;
}

const summaryOf = (...parts: (string | undefined)[]) => {
  const known = parts.filter(Boolean).join(" ");
  return known ? `Failed query (${known})` : "Failed query";
};

/** Cuts a failed query's message out of a string: it holds the statement and values. */
export function cutFailedQuery(text: string): string {
  const at = text.indexOf("Failed query: ");
  if (at < 0) return text;
  const operation = operationOf(text.slice(at).split("\nparams:")[0]);
  return text.slice(0, at) + summaryOf(operation);
}

/** A database error as a `QueryError`; anything else is returned as it is. */
export function toQueryError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const outer = err as Error & Source;
  const wrapped = typeof outer.query === "string" && "params" in outer;
  const server =
    typeof outer.severity === "string" &&
    /^[0-9A-Z]{5}$/.test(String(outer.code));
  if (!wrapped && !server) return err;

  const source = ((wrapped ? err.cause : err) ?? {}) as Source;
  const code = typeof source.code === "string" ? source.code : undefined;
  const constraint = source.constraint_name ?? source.constraint;
  const column = source.column_name ?? source.column;
  const operation =
    typeof outer.query === "string" ? operationOf(outer.query) : undefined;
  const missing = code === "23502" ? column : undefined;
  const summary = summaryOf(operation, code, constraint ?? missing);

  // Readers of the driver error keep their shape: `cause.code`, `cause.constraint`.
  const fields = { code, constraint, column };
  const cause = Object.assign(
    new Error(code && NAMES_ONLY.test(code) ? source.message : summary),
    fields,
  );
  if (!code && source.name) cause.name = source.name;
  const clean = Object.assign(new QueryError(summary, { cause }), {
    name: "QueryError",
    operation,
    ...fields,
  });
  // The frames only: the head of a stack repeats the message.
  const at = err.stack?.indexOf(err.message) ?? -1;
  const frames = at < 0 ? "" : err.stack!.slice(at + err.message.length);
  clean.stack = `QueryError: ${summary}${frames}`;
  return clean;
}

/** Runs `run`, and lets a database error leave as a `QueryError`. */
export async function cleanQueryErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw toQueryError(err);
  }
}
