/**
 * What to log about an error from the database or the model, with the
 * constraint name. Never its message: a failed query quotes its parameters,
 * which hold the conversation.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    // Drizzle wraps the driver error and keeps its code on `cause`.
    const code =
      (error as { code?: unknown }).code ??
      (error.cause as { code?: unknown } | undefined)?.code;
    // postgres.js calls it `constraint_name`; other drivers `constraint`.
    const constraint = ["constraint_name", "constraint"]
      .flatMap((k) =>
        [error, error.cause].map(
          (o) => (o as Record<string, unknown> | undefined)?.[k],
        ),
      )
      .find((c) => typeof c === "string");
    const label = typeof code === "string" ? code : error.name;
    return constraint ? `${label} ${constraint}` : label;
  }
  return "unknown";
}
