import { UnrecoverableError } from "bullmq";
import { createLogger } from "@/lib/logging";
import { inOrg } from "@/lib/tenancy";
import type {
  IntegrationSyncResult,
  IntegrationSyncTrigger,
  SourceRecords,
} from "@opentab/country-kit";
import { MydataInboundError } from "@opentab/country-gr/mydata";
import { runMydataSync } from "./sync";
import { recordSyncError } from "./sync-state";

const log = createLogger("job:mydata-sync");

// A retry cannot fix these: a bad key, a wrong path, a document that does not
// match the schema, a paging loop, a redirect, or an operational error from AADE.
const UNRECOVERABLE = new Set([
  "auth",
  "endpoint_not_found",
  "invalid_document",
  "pagination_loop",
  "aade_error",
  "redirect",
]);

/** Short code stored as `last_error`: the code and AADE error numbers only. */
function errorCode(err: MydataInboundError): string {
  return err.aadeCodes?.length
    ? `${err.code}:${err.aadeCodes.join(",")}`
    : err.code;
}

/**
 * One myDATA sync for an organisation, as the integration's `sync.run`. The
 * job around it checks the integration is on, stops the schedule when the
 * credentials are gone and queues the follow-up when `more` is set.
 */
export async function runMydataIntegrationSync(
  orgId: string,
  trigger: IntegrationSyncTrigger,
  records: SourceRecords,
): Promise<IntegrationSyncResult> {
  try {
    const result = await runMydataSync(orgId, { trigger, records });
    return { status: result.status, more: result.more };
  } catch (err) {
    if (!(err instanceof MydataInboundError)) throw err;
    if (err.code === "no_credentials") return { status: "credentials_removed" };
    const code = errorCode(err);
    await inOrg({ orgId }, (db) => recordSyncError(db, orgId, code));
    log.warn("mydata-sync failed", { orgId, trigger, code });
    if (err.code === "rate_limited" && err.retryAfterMs !== undefined) {
      // The next scheduled run resumes from the saved page.
      return { status: "rate_limited" };
    }
    if (UNRECOVERABLE.has(err.code)) throw new UnrecoverableError(code);
    throw err;
  }
}
