/**
 * What to log about an error from the database or the model: the SQLSTATE
 * (or the error name) and the constraint, never the message: a failed query
 * quotes its parameters, which hold the conversation.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    // Drizzle wraps the driver error and keeps its code on `cause`.
    const code =
      (error as { code?: unknown }).code ??
      (error.cause as { code?: unknown } | undefined)?.code;
    // postgres.js names the constraint `constraint_name`, others `constraint`.
    const e = error as Record<string, unknown>;
    const c = (error.cause ?? {}) as Record<string, unknown>;
    const constraint = [
      e.constraint_name,
      e.constraint,
      c.constraint_name,
      c.constraint,
    ].find((x) => typeof x === "string");
    const label = typeof code === "string" ? code : error.name;
    return constraint ? `${label} ${constraint}` : label;
  }
  return "unknown";
}
