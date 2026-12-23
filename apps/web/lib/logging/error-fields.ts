import { describeError } from "./describe-error";

/** What Drizzle puts at the start of the message of a failed query. */
const FAILED_QUERY = "Failed query:";
const SQLSTATE = /^[0-9A-Z]{5}$/;

function carriesSqlstate(error: Error): boolean {
  const own = (error as { code?: unknown }).code;
  const inner = (error.cause as { code?: unknown } | undefined)?.code;
  return [own, inner].some((c) => typeof c === "string" && SQLSTATE.test(c));
}

function isDatabaseError(error: Error): boolean {
  return carriesSqlstate(error) || error.message.includes(FAILED_QUERY);
}

/**
 * The log fields for a caught error. A database error gives its name, SQLSTATE
 * and constraint (`describeError`), not its message. Any other error keeps
 * its message.
 */
export function errorFields(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { errorMessage: String(err) };
  if (isDatabaseError(err)) {
    return { errorName: err.name, error: describeError(err) };
  }
  return { errorName: err.name, errorMessage: err.message };
}

/** Replaces a string that holds a query text by its short form. */
export function cutFailedQuery(text: string): string {
  return text.includes(FAILED_QUERY) ? "Failed query" : text;
}

// One V8 frame: "    at fn (path:line:col)", "    at path:line:col", or a
// native or anonymous one. Nothing else counts as a frame.
const FRAME =
  /^ {4}at (?:[^\n]+ \()?(?:[^\n()]+:\d+:\d+|<anonymous>|native)\)?$/;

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
 * The error to throw out of a job, for a database error: its short form, with
 * name, SQLSTATE and constraint, and the frames of the stack. Other errors pass unchanged.
 */
export function withoutQueryText(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  if (
    !err.message.includes(FAILED_QUERY) &&
    !err.stack?.includes(FAILED_QUERY)
  ) {
    return err;
  }
  const safe = new Error(`Failed query (${describeError(err)})`);
  safe.name = err.name;
  const frames = framesAfterMessage(err);
  safe.stack = [`${safe.name}: ${safe.message}`, ...frames].join("\n");
  const from = (key: "code" | "constraint") =>
    (err as unknown as Record<string, unknown>)[key] ??
    (err.cause as Record<string, unknown> | undefined)?.[key];
  Object.assign(safe, { code: from("code"), constraint: from("constraint") });
  return safe;
}
