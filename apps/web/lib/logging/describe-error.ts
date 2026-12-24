/**
 * What to log about an error from the database or the model: its SQLSTATE
 * (or name) and constraint, never its message.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    // Drizzle wraps the driver error and keeps its code on `cause`.
    const code =
      (error as { code?: unknown }).code ??
      (error.cause as { code?: unknown } | undefined)?.code;
    const label = typeof code === "string" ? code : error.name;
    const constraint = constraintOf(error) ?? constraintOf(error.cause);
    return constraint ? `${label} ${constraint}` : label;
  }
  return "unknown";
}

/** The constraint of one error: postgres.js calls it `constraint_name`, other drivers `constraint`. */
export function constraintOf(e: unknown) {
  const { constraint_name, constraint } = (e ?? {}) as Record<string, unknown>;
  return [constraint_name, constraint].find((c) => typeof c === "string");
}
