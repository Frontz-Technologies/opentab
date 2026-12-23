import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { enabledIntegrations } from "@/lib/country";

/**
 * What the credit note page tells about the tax system. Sending reaches it only
 * when direct submission is on and myDATA is connected; a copy it already
 * confirmed stays valid there whatever happens here.
 */
export async function loadCreditNoteTaxState(
  db: Db,
  org: Parameters<typeof enabledIntegrations>[1],
  creditNoteId: string,
) {
  const sendsToTaxAuthority =
    isDirectSubmissionEnabled() &&
    (await enabledIntegrations(db, org)).some((i) => i.kind === "mydata");
  const [confirmed] = await db
    .select({ mark: countryIntegrationSubmissions.externalId })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, org.id),
        eq(countryIntegrationSubmissions.creditNoteId, creditNoteId),
        eq(
          countryIntegrationSubmissions.status,
          COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
        ),
      ),
    )
    .limit(1);
  return {
    sendsToTaxAuthority,
    confirmedAtMydata: confirmed !== undefined,
    mydataMark: confirmed?.mark ?? null,
  };
}
