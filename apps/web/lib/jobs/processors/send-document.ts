import { UnrecoverableError } from "bullmq";
import { z } from "zod";
import { SEND_IN_PROGRESS_CODE } from "@/lib/config";
import { cancelDocument } from "@/lib/country/cancel-document";
import { submitDocument } from "@/lib/country/submit-document";
import { AfterAttemptError } from "@/lib/country/submit-outcome";
import { createLogger } from "@/lib/logging";
import type { inOrg } from "@/lib/tenancy";
import type { OrgJobContext } from "../define-job";

const log = createLogger("job:send-document");

export const sendDocumentPayloadSchema = z.object({
  orgId: z.uuid(),
  documentId: z.uuid(),
  userId: z.string().min(1).nullable(),
  task: z.enum(["send", "cancel"]),
});

export type SendDocumentPayload = z.infer<typeof sendDocumentPayloadSchema>;

/**
 * Sends an issued document to the integrations of its country, or cancels the
 * copy of a void one. A send is never repeated by the queue: a refusal or an
 * unclear answer is the result of the job, and so is any error after the
 * attempt row was written (the row says what is known). Only an error from
 * before that row may be thrown for a retry. A cancel that meets a running
 * send throws, so it is tried again later.
 */
export async function processSendDocument(
  data: SendDocumentPayload,
  { inOrg: bound }: Pick<OrgJobContext, "inOrg">,
) {
  const { orgId, documentId, userId, task } = data;
  const scoped: typeof inOrg = (identity, fn, options) => {
    if (identity.orgId !== orgId) {
      return Promise.reject(new Error("scope outside the job"));
    }
    return bound(fn, { ...options, userId: identity.userId });
  };
  const args = { orgId, documentId, userId };
  if (task === "cancel") {
    const results = await cancelDocument(args, { inOrg: scoped });
    if (results.some((r) => r.errorCode === SEND_IN_PROGRESS_CODE)) {
      throw new Error("A send of this document is still running");
    }
    return results;
  }
  try {
    return await submitDocument(args, { inOrg: scoped });
  } catch (error) {
    if (!(error instanceof AfterAttemptError)) throw error;
    // Codes only: the message can carry document data.
    log.error("send failed after the attempt was written", { orgId });
    throw new UnrecoverableError("after_attempt");
  }
}
