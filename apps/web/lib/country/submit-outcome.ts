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
export function takenOver(
  kind: string,
  submissionId: string,
): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    submissionId,
    errorCode: SEND_IN_PROGRESS_CODE,
    error: "The attempt was taken over while the call ran",
  };
}

/** Confirmed for a document voided meanwhile: the copy stays confirmed for the cancel, and the caller is told to cancel. */
export function voidedResult(
  kind: string,
  submissionId: string,
  result: IntegrationSubmitResult,
): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    submissionId,
    externalId: result.externalId,
    errorCode: VOIDED_DURING_SEND_CODE,
    error: "The document was voided while it was sent: cancel the copy",
  };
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
