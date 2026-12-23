/**
 * What to log about an error from the database or the model: the SQLSTATE
 * (or the error name) and the constraint name when there is one. Never its
 * message: a failed query quotes its parameters, which hold the conversation.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    // Drizzle wraps the driver error and keeps its code on `cause`.
    const code =
      (error as { code?: unknown }).code ??
      (error.cause as { code?: unknown } | undefined)?.code;
    // postgres.js names it `constraint_name`, node-postgres and PGlite
    // `constraint`.
    const constraint = [error, error.cause as object | undefined]
      .flatMap((e) => [
        (e as { constraint_name?: unknown } | undefined)?.constraint_name,
        (e as { constraint?: unknown } | undefined)?.constraint,
      ])
      .find((c) => typeof c === "string");
    const label = typeof code === "string" ? code : error.name;
    return typeof constraint === "string" ? `${label} ${constraint}` : label;
  }
  return "unknown";
}
