import { constraintOf as readConstraint } from "./describe-error";

/** What Drizzle puts at the start of the message of a failed query. */
const FAILED_QUERY = "Failed query:";
// Five characters with a digit; `E...` names (EPERM, EBUSY) are system errors.
const SQLSTATE = /^(?!E)(?=.*\d)[0-9A-Z]{5}$/;
const DATABASE_ERROR_NAMES = new Set([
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

/** "insert contacts": the verb and table of a failed query; it holds `$1`, never a value. */
function operationOf(err: Error): string | undefined {
  const head = err.message.split(/\r?\nparams:/)[0];
  if (!head.startsWith(FAILED_QUERY)) return undefined;
  const sql = head.slice(FAILED_QUERY.length).trim();
  const table = '(?:"?\\w+"?\\.)?"?(\\w+)"?';
  const found =
    sql.match(new RegExp(`^(insert)\\s+into\\s+${table}`, "i")) ??
    sql.match(new RegExp(`^(update)\\s+${table}`, "i")) ??
    sql.match(new RegExp(`^(delete)\\s+from\\s+${table}`, "i")) ??
    sql.match(new RegExp(`^(select)\\b[\\s\\S]*?\\bfrom\\s+${table}`, "i"));
  return found ? `${found[1].toLowerCase()} ${found[2]}` : undefined;
}

/** Operation, SQLSTATE (or the name) and constraint of a database error. */
function describeDatabase(err: Error): string {
  return [operationOf(err), sqlstate(err) ?? err.name, constraintOf(err)]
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
    return { errorName: err.name, error: shortForm(err) };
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

// One V8 frame: "    at fn (path:line:col)", "    at path:line:col", or a
// native or anonymous one. A path may hold parentheses.
const FRAME =
  /^ {4}at (?:async )?(?:new )?(?:.+ \((?:.+:\d+:\d+|<anonymous>|native)\)|.+:\d+:\d+|<anonymous>|native)$/;

/**
 * The frames of the stack, taken after the end of the message. The message may
 * hold lines that look like frames, so they are cut by position. A stack that
 * does not hold the message (it was changed after the error was made) gives none.
 */
function framesAfterMessage(err: Error): string[] {
  const stack = err.stack ?? "";
  const at = err.message ? stack.indexOf(err.message) : -1;
  if (at < 0) return [];
  return stack
    .slice(at + err.message.length)
    .split("\n")
    .filter((line) => FRAME.test(line));
}

/**
 * The error to throw out of a job, for a database error: its short form and
 * the frames of the stack. Name, SQLSTATE and constraint stay as properties.
 */
export function withoutQueryText(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  if (
    !isDatabaseError(err) &&
    !err.message.includes(FAILED_QUERY) &&
    !err.stack?.includes(FAILED_QUERY)
  ) {
    return err;
  }
  const safe = new Error(`Failed query (${shortForm(err)})`);
  safe.name = err.name;
  safe.stack = [
    `${safe.name}: ${safe.message}`,
    ...framesAfterMessage(err),
  ].join("\n");
  Object.assign(safe, { code: sqlstate(err), constraint: constraintOf(err) });
  return safe;
}
