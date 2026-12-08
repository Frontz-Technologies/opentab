/**
 * What to log about an error from the database or the model. Never its
 * message: a failed query quotes its parameters, which hold the conversation.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : error.name;
  }
  return "unknown";
}
