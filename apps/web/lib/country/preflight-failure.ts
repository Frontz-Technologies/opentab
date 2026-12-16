import { db } from "@/lib/db";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";

export async function persistPreflightFailure(
  input: {
    invoiceId: string;
    orgId: string;
    countryCode: string;
    kind: string;
    errorMessage: string;
  },
  dbInstance: Db = db,
) {
  const [row] = await dbInstance
    .insert(countryIntegrationSubmissions)
    .values({
      orgId: input.orgId,
      countryCode: input.countryCode,
      kind: input.kind,
      invoiceId: input.invoiceId,
      status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED,
      errorMessage: input.errorMessage,
      attemptCount: 0,
    })
    .returning();
  return row;
}
