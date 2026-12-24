import { constraintOf as readConstraint } from "./describe-error";

/** What Drizzle puts at the start of the message of a failed query. */
const FAILED_QUERY = "Failed query:";
// Five characters with a digit; `E...` names (EPERM, EBUSY) are system errors.
const SQLSTATE = /^(?!E)(?=.*\d)[0-9A-Z]{5}$/;
const DATABASE_ERROR_NAMES = new Set([
  "QueryError",
  "DrizzleQueryError",
  "PostgresError",
  "DatabaseError",
]);
const MAX_DEPTH = 5;

type Node = Record<string, unknown>;

/** The error, then its causes and the parts of an AggregateError. */
function chain(err: unknown, depth = 0): Node[] {
  if (!err || typeof err !== "object" || depth > MAX_DEPTH) return [];
  const node = err as Node;
  const parts = Array.isArray(node.errors) ? node.errors : [];
  return [
    node,
    ...[node.cause, ...parts].flatMap((next) => chain(next, depth + 1)),
  ];
}

function firstString(
  nodes: Node[],
  keys: string[],
  accept: (value: string) => boolean = () => true,
): string | undefined {
  for (const node of nodes) {
    for (const key of keys) {
      const value = node[key];
      if (typeof value === "string" && accept(value)) return value;
    }
  }
  return undefined;
}

function sqlstate(err: Error): string | undefined {
  return firstString(chain(err), ["code"], (v) => SQLSTATE.test(v));
}

function constraintOf(err: Error): string | undefined {
  return chain(err)
    .map(readConstraint)
    .find((c): c is string => typeof c === "string");
}

function isDatabaseError(err: Error): boolean {
  return (
    sqlstate(err) !== undefined ||
    err.message.includes(FAILED_QUERY) ||
    chain(err).some((n) => DATABASE_ERROR_NAMES.has(String(n.name)))
  );
}

/** "insert contacts": the statement of a failed query, from the first error in the chain that has one. */
function operationOf(err: Error): string | undefined {
  return firstString(chain(err), ["operation"]);
}

/** Operation, SQLSTATE (or the name) and constraint of a database error. */
function describeDatabase(err: Error): string {
  const code = sqlstate(err) ?? firstString(chain(err), ["code"]);
  return [operationOf(err), code ?? err.name, constraintOf(err)]
    .filter(Boolean)
    .join(" ");
}

/** What one error is, without its message: a database error, or its code or name. */
function shortForm(err: Error): string {
  if (err instanceof AggregateError) {
    return err.errors
      .map((part) => (part instanceof Error ? shortForm(part) : typeof part))
      .join(",");
  }
  if (isDatabaseError(err)) return describeDatabase(err);
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : err.name;
}

/**
 * The log fields for a caught error. A database error gives its operation,
 * SQLSTATE and constraint, an AggregateError the short form of its parts, not
 * their messages. Any other error keeps its message and its `code`.
 */
export function errorFields(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { errorMessage: String(err) };
  if (err instanceof AggregateError || isDatabaseError(err)) {
    // The server's text, which `QueryError` keeps only where it names no value.
    const reason = firstString(
      chain(err).filter((node) => node.name === "QueryError"),
      ["reason"],
    );
    return {
      errorName: err.name,
      error: shortForm(err),
      ...(reason ? { reason } : {}),
    };
  }
  const code = (err as { code?: unknown }).code;
  return {
    errorName: err.name,
    errorMessage: err.message,
    ...(typeof code === "string" ? { errorCode: code } : {}),
  };
}

/** The error as one line for a text column: the short form of a database error, else its message. */
export function errorSummary(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err instanceof AggregateError || isDatabaseError(err)
    ? shortForm(err)
    : err.message;
}

/** Replaces a string that holds a query text by its short form. */
export function cutFailedQuery(text: string): string {
  return text.includes(FAILED_QUERY) ? "Failed query" : text;
}
