import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
} from "@opentab/db/schema";
import type { IntegrationSubmitResult } from "@opentab/country-kit";
import { SEND_IN_PROGRESS_CODE, VOIDED_DURING_SEND_CODE } from "@/lib/config";
import { ACTIVITY_TYPE, type ActivityType } from "@/lib/entities";
import { NO_ERROR } from "./retry-check";
import type { SubmitInvoiceResult } from "./submit-invoice";

/** Writes an activity entry on the document. */
type Note = (
  db: Db,
  type: ActivityType,
  payload: Record<string, unknown>,
) => Promise<void>;

/** The outcome of the call and its activity, in one transaction. */
export async function storeOutcome(
  db: Db,
  orgId: string,
  attempt: Attempt,
  result: IntegrationSubmitResult,
  credId: string | undefined,
  note: Note,
): Promise<"stored" | "taken" | "voided"> {
  const proof = {
    requestJson: result.requestPayload ?? null,
    responseJson: result.responsePayload ?? null,
  };
  if (!result.ok) {
    const { errorCode, errorMessage } = result;
    const mine = await finish(db, orgId, attempt, {
      status: STATUS.FAILED,
      errorCode,
      errorMessage,
      ...proof,
    });
    if (mine) {
      await note(db, ACTIVITY_TYPE.MYDATA_FAILED, { errorCode, errorMessage });
    }
    return mine ? "stored" : "taken";
  }
  const mine = await finish(db, orgId, attempt, {
    status: STATUS.CONFIRMED,
    externalId: result.externalId,
    qrUrl: result.qrUrl,
    ...proof,
    ...NO_ERROR,
    submittedAt: new Date(),
  });
  if (!mine) return "taken";
  await stamp(db, orgId, credId);
  await note(db, ACTIVITY_TYPE.MYDATA_CONFIRMED, {
    externalId: result.externalId,
  });
  const [doc] = await db
    .select({ status: documents.status })
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), eq(documents.id, attempt.documentId)),
    );
  return doc?.status === "void" ? "voided" : "stored";
}

/** The attempt this call opened: only it may write the outcome. */
export interface Attempt {
  submissionId: string;
  documentId: string;
  token: Date;
}

/** Another call took the attempt over while the integration ran: its newer state stays. */
export const takenOver = (kind: string, submissionId: string) =>
  refusal(
    kind,
    submissionId,
    SEND_IN_PROGRESS_CODE,
    "The attempt was taken over",
  );

/** Confirmed for a document voided meanwhile: the copy stays confirmed for the cancel, and the caller is told to cancel. */
export const voidedResult = (
  kind: string,
  submissionId: string,
  { externalId }: IntegrationSubmitResult,
) =>
  refusal(
    kind,
    submissionId,
    VOIDED_DURING_SEND_CODE,
    "Voided while sent: cancel the copy",
    externalId,
  );

function refusal(
  kind: string,
  submissionId: string,
  errorCode: string,
  error: string,
  externalId?: string,
): SubmitInvoiceResult {
  return { kind, ok: false, submissionId, errorCode, error, externalId };
}

/** Writes the end of an attempt (one call was made); false when the attempt is no longer the one this call opened. */
async function finish(
  db: Db,
  orgId: string,
  { submissionId, token }: Attempt,
  set: Partial<typeof submissions.$inferInsert>,
): Promise<boolean> {
  const rows = await db
    .update(submissions)
    .set({ ...set, attemptCount: 1, updatedAt: new Date() })
    .where(
      and(
        eq(submissions.id, submissionId),
        eq(submissions.orgId, orgId),
        eq(submissions.status, STATUS.PENDING),
        eq(submissions.updatedAt, token),
      ),
    )
    .returning({ id: submissions.id });
  return rows.length > 0;
}

/** A confirmed send proves the credential works. */
async function stamp(db: Db, orgId: string, credId?: string) {
  if (!credId) return;
  await db
    .update(countryIntegrationCredentials)
    .set({ lastValidatedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(countryIntegrationCredentials.id, credId),
        eq(countryIntegrationCredentials.orgId, orgId),
      ),
    );
}

/** The integration call threw: the attempt fails with the message, and its activity. */
export async function storeThrown(
  db: Db,
  orgId: string,
  attempt: Attempt,
  errorMessage: string,
  note: Note,
): Promise<boolean> {
  const mine = await finish(db, orgId, attempt, {
    status: STATUS.FAILED,
    errorMessage,
  });
  if (mine) await note(db, ACTIVITY_TYPE.MYDATA_FAILED, { errorMessage });
  return mine;
}
