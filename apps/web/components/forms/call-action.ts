import * as Sentry from "@sentry/nextjs";

/** A rejected call is reported and gives null, so the screen stays. */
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
