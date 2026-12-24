import { eq } from "drizzle-orm";
import { z } from "zod";
import { organisations } from "@opentab/db/schema";
import { enabledIntegrations } from "@/lib/country";
import { createLogger } from "@/lib/logging";
import type { OrgJobContext } from "../define-job";
import { enqueueIntegrationSync, unscheduleIntegrationSync } from "../queues";

const log = createLogger("job:integration-sync");

// Boundary validation: a poisoned Redis value must not reach the sync.
export const integrationSyncPayloadSchema = z.looseObject({
  orgId: z.uuid(),
  kind: z.string().min(1),
  trigger: z.enum(["schedule", "manual", "continue"]),
});

/** Delay before the follow-up run of a sync that stopped at its page cap. */
const CONTINUE_DELAY_MS = 60_000;

/**
 * Runs the sync of one integration for one organisation, if it is on for that
 * organisation right now. A sync that is off is skipped and logged; the
 * schedule is left to the reconcile, which owns it.
 */
export async function processIntegrationSync(
  data: z.output<typeof integrationSyncPayloadSchema>,
  { orgId, inOrg }: Pick<OrgJobContext, "orgId" | "inOrg">,
): Promise<{ status: string }> {
  const { kind, trigger } = data;
  const enabled = await inOrg(async (db) => {
    const [org] = await db
      .select({ id: organisations.id, countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    return org ? enabledIntegrations(db, org) : [];
  });
  const integration = enabled.find((i) => i.kind === kind);
  if (!integration?.sync) {
    log.warn("integration sync skipped: not enabled", { orgId, kind, trigger });
    return { status: "not_enabled" };
  }

  const result = await integration.sync.run(orgId, trigger);
  if (result.status === "credentials_removed") {
    await unscheduleIntegrationSync(kind, orgId);
    log.warn("integration scheduler stopped: credentials removed", {
      orgId,
      kind,
    });
  } else if (result.more) {
    await enqueueIntegrationSync(kind, orgId, "continue", {
      delay: CONTINUE_DELAY_MS,
    });
  }
  log.info("integration sync finished", {
    orgId,
    kind,
    trigger,
    status: result.status,
    more: result.more ?? false,
  });
  return { status: result.status };
}
