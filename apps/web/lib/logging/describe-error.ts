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
    // postgres.js names it `constraint_name`, the others `constraint`.
    const constraint =
      (error as { constraint_name?: unknown }).constraint_name ??
      (error.cause as { constraint_name?: unknown } | undefined)
        ?.constraint_name ??
      (error as { constraint?: unknown }).constraint ??
      (error.cause as { constraint?: unknown } | undefined)?.constraint;
    const label = typeof code === "string" ? code : error.name;
    return typeof constraint === "string" ? `${label} ${constraint}` : label;
  }
  return "unknown";
}
