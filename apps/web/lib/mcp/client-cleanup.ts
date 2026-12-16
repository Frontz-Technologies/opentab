import type { createAuthMiddleware } from "better-auth/api";

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];
type Adapter = HookContext["context"]["adapter"];

const DAY_MS = 24 * 60 * 60 * 1000;
/** Clients looked at per run; the next run takes the rest. */
const BATCH = 500;
/** Rows read per page when looking for clients that are in use. */
const PAGE = 1000;

/**
 * The library stores a client the moment its document is read, which happens
 * before anyone signs in. So anyone can make it store rows. This removes the
 * ones that were last touched over a day ago and that nobody ever consented
 * to or holds a token for. A client with a consent or a token is never
 * removed here.
 */
export async function deleteIdleClients(
  adapter: Adapter,
  now: number = Date.now(),
): Promise<number> {
  const old = await adapter.findMany<{ clientId: string }>({
    model: "oauthClient",
    where: [
      { field: "updatedAt", operator: "lt", value: new Date(now - DAY_MS) },
    ],
    limit: BATCH,
  });
  if (old.length === 0) return 0;
  const ids = old.map((c) => c.clientId);
  const inUse = new Set<string>();
  for (const model of ["oauthConsent", "oauthRefreshToken"]) {
    // The adapter returns 100 rows unless told otherwise, so read every page.
    for (let offset = 0; ; offset += PAGE) {
      const rows = await adapter.findMany<{ clientId: string }>({
        model,
        where: [{ field: "clientId", operator: "in", value: ids }],
        limit: PAGE,
        offset,
        sortBy: { field: "id", direction: "asc" },
      });
      for (const row of rows) inUse.add(row.clientId);
      if (rows.length < PAGE) break;
    }
  }
  const idle = ids.filter((id) => !inUse.has(id));
  if (idle.length === 0) return 0;
  await adapter.deleteMany({
    model: "oauthClient",
    where: [{ field: "clientId", operator: "in", value: idle }],
  });
  return idle.length;
}

/** Runs `deleteIdleClients` at most once per `everyMs`; errors are only logged. */
export function createClientSweeper(everyMs = 10 * 60 * 1000) {
  let lastRun = 0;
  return async (ctx: HookContext): Promise<void> => {
    const now = Date.now();
    if (now - lastRun < everyMs) return;
    lastRun = now;
    try {
      await deleteIdleClients(ctx.context.adapter, now);
    } catch (error) {
      ctx.context.logger.error("could not remove idle OAuth clients", error);
    }
  };
}
