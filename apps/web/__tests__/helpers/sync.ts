import type { SourceRecords } from "@opentab/country-kit";
import { runMydataSync as run } from "@/lib/country/providers/gr/integrations/mydata/inbound/sync";
import { sourceRecords } from "@/lib/worker/source-records";

const port = (orgId: string) => sourceRecords(orgId, "integration-sync");

/** The books as the worker gives them to a sync. */
export const records = (orgId: string): SourceRecords => ({
  book: async (id) => (await port(orgId)).book(id),
  correct: async (...args) => (await port(orgId)).correct(...args),
  confirmSent: async (id, documentId) =>
    (await port(orgId)).confirmSent(id, documentId),
  linkCredit: async (id) => (await port(orgId)).linkCredit(id),
  cancel: async (...args) => (await port(orgId)).cancel(...args),
});

export const runMydataSync = (
  orgId: string,
  opts: { trigger: Parameters<typeof run>[1]["trigger"] },
) => run(orgId, { ...opts, records: records(orgId) });
