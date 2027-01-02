import type { SourceRecords } from "@opentab/country-kit";
import { contextForJob, execute } from "@/lib/capabilities";
import type { QueueName } from "@/lib/jobs";

/** A job's way to the books, with one context for all its records. */
export async function sourceRecords(
  orgId: string,
  job: QueueName,
): Promise<SourceRecords> {
  const context = await contextForJob(orgId, job);
  const run = async <N extends Parameters<typeof execute>[0]>(
    name: N,
    input: object,
  ) => {
    const result = await execute(name, input as never, context);
    if (!result.ok) throw new Error(result.error.code);
    return result.data;
  };
  return {
    book: (inboxItemId) => run("book_source_record", { inboxItemId }),
    correct: (inboxItemId, record, manualOnly) =>
      run("apply_source_correction", { inboxItemId, record, manualOnly }),
    confirmSent: (inboxItemId, documentId) =>
      run("confirm_sent_document", { inboxItemId, documentId }),
    linkCredit: (inboxItemId) => run("link_source_credit", { inboxItemId }),
    cancel: (inboxItemId, cancellationMark, gaveUp) =>
      run("apply_source_cancellation", {
        inboxItemId,
        cancellationMark,
        gaveUp,
      }),
  };
}
