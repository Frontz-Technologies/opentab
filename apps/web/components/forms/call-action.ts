import * as Sentry from "@sentry/nextjs";

/**
 * Runs a server action call. A rejected call (database down, network error) is
 * reported and returns null, so the screen and the filled form stay. Next.js
 * redirects pass through.
 */
export async function callAction<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch (err) {
    const digest = (err as { digest?: unknown } | null)?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_")) throw err;
    Sentry.captureException(err, { extra: { scope: "server action" } });
    return null;
  }
}
