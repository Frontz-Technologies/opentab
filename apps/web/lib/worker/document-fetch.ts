import { contextForJob, execute } from "@/lib/capabilities";
import {
  runDocumentFetchSweep,
  type AttachSource,
  type SweepResult,
} from "@/lib/document-fetch";
import { QUEUE, type SystemJobContext } from "@/lib/jobs";

/** The attach as the audited command; anything but an outcome is retried. */
export const attachFetchedPdf: AttachSource = async (
  orgId,
  inboxItemId,
  fileId,
) => {
  const result = await execute(
    "attach_source_document",
    { inboxItemId, fileId },
    await contextForJob(orgId, QUEUE.DOCUMENT_FETCH),
  );
  // A record or file that is not there any more changes nothing.
  if (!result.ok && result.error.code === "not_found") return "gone";
  if (!result.ok) throw new Error(result.error.code);
  if (result.data.kind === "busy") throw new Error("busy");
  return result.data.kind;
};

/** One bounded pass over the myDATA documents whose PDF is due. */
export async function processDocumentFetch(
  jobs: SystemJobContext,
): Promise<SweepResult> {
  return runDocumentFetchSweep(jobs, { attach: attachFetchedPdf });
}
