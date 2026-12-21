import { UnrecoverableError } from "bullmq";
import { z } from "zod";
import { createLogger } from "@/lib/logging";
import { enqueueMydataSync, unscheduleMydataSync } from "@/lib/jobs";
import { MydataInboundError } from "@opentab/country-gr/mydata";
import { runMydataSync } from "./sync";
import { recordSyncError } from "./sync-state";

const log = createLogger("job:mydata-sync");

// Boundary validation: a poisoned Redis value must not reach the sync.
const payloadSchema = z.object({
  orgId: z.string().uuid(),
  trigger: z.enum(["schedule", "manual", "continue"]),
});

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

/** Delay before the follow-up run of a sync that stopped at its page cap. */
const CONTINUE_DELAY_MS = 60_000;

/** Short code stored as `last_error`: the code and AADE error numbers only. */
function errorCode(err: MydataInboundError): string {
  return err.aadeCodes?.length
    ? `${err.code}:${err.aadeCodes.join(",")}`
    : err.code;
}

export async function processMydataSync(
  rawPayload: unknown,
): Promise<{ status: string }> {
  const parsed = payloadSchema.safeParse(rawPayload);
  // A bad payload never gets better on retry.
  if (!parsed.success) throw new UnrecoverableError("invalid_payload");
  const { orgId, trigger } = parsed.data;
  try {
    const result = await runMydataSync(orgId, { trigger });
    if (result.status === "credentials_removed") {
      // The org has no active credentials any more: stop the schedule.
      await unscheduleMydataSync(orgId);
    } else if (result.more) {
      await enqueueMydataSync(orgId, "continue", { delay: CONTINUE_DELAY_MS });
    }
    log.info("mydata-sync finished", {
      orgId,
      trigger,
      status: result.status,
      more: result.more,
    });
    return { status: result.status };
  } catch (err) {
    if (!(err instanceof MydataInboundError)) throw err;
    if (err.code === "no_credentials") {
      await unscheduleMydataSync(orgId);
      return { status: "credentials_removed" };
    }
    const code = errorCode(err);
    await recordSyncError(orgId, code);
    log.warn("mydata-sync failed", { orgId, trigger, code });
    if (err.code === "rate_limited" && err.retryAfterMs !== undefined) {
      // The next scheduled run resumes from the saved page.
      return { status: "rate_limited" };
    }
    if (UNRECOVERABLE.has(err.code)) throw new UnrecoverableError(code);
    throw err;
  }
}
