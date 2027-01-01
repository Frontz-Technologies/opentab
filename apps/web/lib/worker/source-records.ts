import type { SourceRecords } from "@opentab/country-kit";
import {
  contextForJob,
  execute,
  type ExecutionContext,
} from "@/lib/capabilities";
import type { QueueName } from "@/lib/jobs";

/** A job's way to the books: one context, built on the first record. */
export function sourceRecords(orgId: string, job: QueueName): SourceRecords {
  let context: Promise<ExecutionContext> | undefined;
  return {
    async book(inboxItemId) {
      context ??= contextForJob(orgId, job);
      const result = await execute(
        "book_source_record",
        { inboxItemId },
        await context,
      );
      if (!result.ok) throw new Error(result.error.code);
      return result.data;
    },
  };
}
