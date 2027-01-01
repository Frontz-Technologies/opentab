import type { Db } from "@opentab/db";
import { targetColumns, type SubmissionTarget } from "./submission-target";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";

export async function persistPreflightFailure(
  input: SubmissionTarget & {
    orgId: string;
    countryCode: string;
    kind: string;
    errorMessage: string;
    errorCode?: string;
  },
  db: Db,
) {
  const [row] = await db
    .insert(countryIntegrationSubmissions)
    .values({
      orgId: input.orgId,
      countryCode: input.countryCode,
      kind: input.kind,
      ...targetColumns(input),
      status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED,
      errorMessage: input.errorMessage,
      errorCode: input.errorCode ?? null,
      attemptCount: 0,
    })
    .returning();
  return row;
}
