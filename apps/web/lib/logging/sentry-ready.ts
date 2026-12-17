// One shared import of the SDK, so log calls and the final flush run in call order.
let ready: Promise<typeof import("@sentry/nextjs") | null> | undefined;

// Resolves to null when the SDK cannot load; callers then send nothing.
export function sentryReady() {
  ready ??= import("@sentry/nextjs").catch(() => null);
  return ready;
}
