import type { SourceRecords } from "@opentab/country-kit";
import { runMydataSync as run } from "@/lib/country/providers/gr/integrations/mydata/inbound/sync";
import { sourceRecords } from "@/lib/worker/source-records";

/** The books as the worker gives them to a sync. */
export const records = (orgId: string): SourceRecords => ({
  book: async (id) => (await sourceRecords(orgId, "integration-sync")).book(id),
  correct: async (...args) =>
    (await sourceRecords(orgId, "integration-sync")).correct(...args),
  cancel: async (...args) =>
    (await sourceRecords(orgId, "integration-sync")).cancel(...args),
});

export const runMydataSync = (
  orgId: string,
  opts: { trigger: Parameters<typeof run>[1]["trigger"] },
) => run(orgId, { ...opts, records: records(orgId) });
