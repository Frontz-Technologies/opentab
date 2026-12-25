import { and, eq, or, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
} from "@opentab/db/schema";
import type { IntegrationSubmitResult } from "@opentab/country-kit";
import {
  SEND_ABSENT_CONFIRMED_CODE,
  SEND_IN_PROGRESS_CODE,
  VOIDED_DURING_SEND_CODE,
} from "@/lib/config";
import { ACTIVITY_TYPE, type ActivityType } from "@/lib/entities";
import { NO_ERROR, requestWithIssuer, type SentIssuer } from "./retry-check";
import type { SubmitInvoiceResult } from "./submit-invoice";

/** An error from after the attempt row was written: a retry could send twice, so nothing may repeat the send. */
export class AfterAttemptError extends Error {
  constructor(cause: unknown) {
    super("The send failed after its attempt was written", { cause });
    this.name = "AfterAttemptError";
  }
}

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
    requestJson: requestWithIssuer(result.requestPayload, attempt.issuer),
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
  const confirmed = {
    status: STATUS.CONFIRMED,
    externalId: result.externalId,
    qrUrl: result.qrUrl,
    ...proof,
    ...NO_ERROR,
    submittedAt: new Date(),
  };
  // A person decided meanwhile ("it is not there", or a MARK nobody checked): the authority's answer replaces it, never dropped.
  const mine =
    (await finish(db, orgId, attempt, confirmed)) ||
    (await lateConfirm(db, orgId, attempt, confirmed));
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

export interface Attempt {
  submissionId: string;
  documentId: string;
  token: Date;
  issuer: SentIssuer | null;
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

/** Confirmed for a document voided meanwhile: the copy stays confirmed, the caller cancels it. */
export const voidedResult = (
  kind: string,
  submissionId: string,
  { externalId }: IntegrationSubmitResult,
) => ({
  ...takenOver(kind, submissionId),
  externalId,
  errorCode: VOIDED_DURING_SEND_CODE,
  error: "Voided while sent: cancel the copy",
});

/** Writes the end of an attempt (one call was made); false when the attempt is no longer the one this call opened. */
export async function finish(
  db: Db,
  orgId: string,
  { submissionId, token }: Pick<Attempt, "submissionId" | "token">,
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

/** The answer of a call whose attempt a person already decided on: stored where that decision stands. */
async function lateConfirm(
  db: Db,
  orgId: string,
  { submissionId }: Pick<Attempt, "submissionId">,
  set: Partial<typeof submissions.$inferInsert>,
): Promise<boolean> {
  const rows = await db
    .update(submissions)
    .set({ ...set, attemptCount: 1, updatedAt: new Date() })
    .where(
      and(
        eq(submissions.id, submissionId),
        eq(submissions.orgId, orgId),
        or(
          and(
            eq(submissions.status, STATUS.FAILED),
            eq(submissions.errorCode, SEND_ABSENT_CONFIRMED_CODE),
          ),
          and(
            eq(submissions.status, STATUS.CONFIRMED),
            sql`${submissions.requestJson}->'resolution'->>'verified' = 'false'`,
          ),
        ),
      ),
    )
    .returning({ id: submissions.id });
  return rows.length > 0;
}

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
