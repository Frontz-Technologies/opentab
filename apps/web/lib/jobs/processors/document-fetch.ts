import { runDocumentFetchSweep, type SweepResult } from "@/lib/document-fetch";

/** One bounded pass over the myDATA documents whose PDF is due. */
export async function processDocumentFetch(): Promise<SweepResult> {
  return runDocumentFetchSweep();
}
