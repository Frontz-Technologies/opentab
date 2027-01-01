import { runDocumentFetchSweep, type SweepResult } from "@/lib/document-fetch";
import type { SystemJobContext } from "@/lib/jobs";

/** One bounded pass over the myDATA documents whose PDF is due. */
export async function processDocumentFetch(
  jobs: SystemJobContext,
): Promise<SweepResult> {
  return runDocumentFetchSweep(jobs);
}
