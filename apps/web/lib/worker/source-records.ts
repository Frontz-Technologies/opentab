import type { SourceRecords } from "@opentab/country-kit";
import { contextForJob, execute } from "@/lib/capabilities";
import type { QueueName } from "@/lib/jobs";

/** A job's way to the books, with one context for all its records. */
export async function sourceRecords(
  orgId: string,
  job: QueueName,
): Promise<SourceRecords> {
  const context = await contextForJob(orgId, job);
  return {
    async book(inboxItemId) {
      const result = await execute(
        "book_source_record",
        { inboxItemId },
        context,
      );
      if (!result.ok) throw new Error(result.error.code);
      return result.data;
    },
  };
}
