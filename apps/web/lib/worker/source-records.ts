import type { BookOutcome, SourceRecords } from "@opentab/country-kit";
import { contextForJob, execute } from "@/lib/capabilities";
import type { QueueName } from "@/lib/jobs";

/** A job's way to the books, with one context for all its records. */
export async function sourceRecords(
  orgId: string,
  job: QueueName,
): Promise<SourceRecords> {
  const context = await contextForJob(orgId, job);
  const run = async (
    name: "book_source_record" | "apply_source_correction",
    input: object,
  ) => {
    const result = await execute(name, input as never, context);
    if (!result.ok) throw new Error(result.error.code);
    return result.data as BookOutcome;
  };
  return {
    book: (inboxItemId) => run("book_source_record", { inboxItemId }),
    correct: (inboxItemId, record, manualOnly) =>
      run("apply_source_correction", { inboxItemId, record, manualOnly }),
  };
}
