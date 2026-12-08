/**
 * What to log about an error from the database or the model. Never its
 * message: a failed query quotes its parameters, which hold the conversation.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    // Drizzle wraps the driver error and keeps its code on `cause`.
    const code =
      (error as { code?: unknown }).code ??
      (error.cause as { code?: unknown } | undefined)?.code;
    return typeof code === "string" ? code : error.name;
  }
  return "unknown";
}
