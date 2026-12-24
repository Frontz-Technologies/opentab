import { syncIntegration } from "@/lib/country";
import { createLogger } from "@/lib/logging";
import { system } from "@/lib/tenancy/system";
import {
  listIntegrationSchedulers,
  listLegacyMydataSchedulerOrgIds,
  removeLegacyMydataReconcile,
  removeLegacyMydataScheduler,
  scheduleIntegrationSync,
  unscheduleIntegrationSync,
} from "./queues";

const log = createLogger("job:integration-schedulers");

// The kind the old `mydata-sync-<org>` schedulers were for.
const LEGACY_KIND = "mydata";

type Pair = { kind: string; orgId: string };
const keyOf = ({ kind, orgId }: Pair) => `${kind}|${orgId}`;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The pairs that should have a scheduler, with the interval their provider declares. */
async function wantedPairs(orgId?: string): Promise<{
  rows: number;
  wanted: Map<string, Pair & { everyMs: number }>;
}> {
  const rows = await system.activeIntegrationCredentials(orgId);
  const wanted = new Map<string, Pair & { everyMs: number }>();
  for (const { orgId: org, countryCode, kind } of rows) {
    const integration = syncIntegration(countryCode, kind);
    if (integration) {
      wanted.set(keyOf({ kind, orgId: org }), {
        kind,
        orgId: org,
        everyMs: integration.sync.everyMs,
      });
    }
  }
  return { rows: rows.length, wanted };
}

/**
 * Makes the schedulers match the credentials: one per (kind, organisation)
 * whose provider declares a sync and whose credential is active. One failing
 * pair never stops the others. BullMQ upsert requeues waiting jobs and
 * rewrites delayed ones, so only missing schedulers are created; refresh: true
 * (worker boot) re-upserts all so a changed interval applies.
 *
 * A lookup that returns no credential at all removes nothing: that is as
 * likely a broken lookup as an empty install. Every removal is logged.
 *
 * The first run also replaces the ids an earlier release used. An old
 * scheduler goes only after its new one exists, so none is lost; it goes in
 * the same run, so none is doubled.
 */
export async function reconcileIntegrationSchedulers(
  opts: { refresh?: boolean } = {},
): Promise<{ scheduled: number; removed: number; legacyRemoved: number }> {
  const { rows, wanted } = await wantedPairs();
  const existing = await listIntegrationSchedulers();
  const legacy = await listLegacyMydataSchedulerOrgIds();
  const have = new Set(existing.map(keyOf));
  let scheduled = 0;
  let removed = 0;
  let legacyRemoved = 0;

  for (const pair of wanted.values()) {
    if (!opts.refresh && have.has(keyOf(pair))) continue;
    try {
      await scheduleIntegrationSync(pair.kind, pair.orgId, pair.everyMs);
      have.add(keyOf(pair));
      scheduled++;
    } catch (err) {
      log.warn("could not schedule integration sync", {
        ...pair,
        errorMessage: errorMessage(err),
      });
    }
  }

  if (rows === 0 && existing.length + legacy.length > 0) {
    log.warn(
      "integration reconcile saw no credentials; keeping every scheduler",
      { schedulers: existing.length + legacy.length },
    );
    return { scheduled, removed, legacyRemoved };
  }

  // A credential saved after the first read has just made its own scheduler;
  // look again before removing anything.
  const stillWanted = async (pair: Pair): Promise<boolean> =>
    (await wantedPairs(pair.orgId)).wanted.has(keyOf(pair));

  for (const pair of existing) {
    if (wanted.has(keyOf(pair))) continue;
    try {
      if (await stillWanted(pair)) continue;
      await unscheduleIntegrationSync(pair.kind, pair.orgId);
      log.info("integration scheduler removed", {
        ...pair,
        reason: "no active credential",
      });
      removed++;
    } catch (err) {
      log.warn("could not remove integration scheduler", {
        ...pair,
        errorMessage: errorMessage(err),
      });
    }
  }

  for (const orgId of legacy) {
    const pair = { kind: LEGACY_KIND, orgId };
    try {
      if (!have.has(keyOf(pair)) && (await stillWanted(pair))) continue;
      await removeLegacyMydataScheduler(orgId);
      log.info("old myDATA scheduler removed", {
        orgId,
        replaced: have.has(keyOf(pair)),
      });
      legacyRemoved++;
    } catch (err) {
      log.warn("could not remove old myDATA scheduler", {
        orgId,
        errorMessage: errorMessage(err),
      });
    }
  }
  try {
    await removeLegacyMydataReconcile();
  } catch (err) {
    log.warn("could not remove old myDATA reconcile", {
      errorMessage: errorMessage(err),
    });
  }
  return { scheduled, removed, legacyRemoved };
}
