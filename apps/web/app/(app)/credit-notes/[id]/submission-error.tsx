import { and, desc, eq, sql } from "drizzle-orm";
import { AlertCircle } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { storedErrorText } from "@opentab/country-kit";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  creditNotes,
  CREDIT_NOTE_STATUS,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
} from "@opentab/db/schema";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { sendOutcome } from "@/lib/country/send-outcome";

/**
 * Why the tax authority does not have this credit note, when the last send
 * failed. A cancelled credit note shows nothing when the refusal is definite;
 * when nobody knows if it arrived, it shows a warning, whether sending is on or
 * off.
 */
export async function SubmissionError({
  db,
  orgId,
  creditNoteId,
}: {
  db: Db;
  orgId: string;
  creditNoteId: string;
}) {
  const [note] = await db
    .select({ status: creditNotes.status })
    .from(creditNotes)
    .where(and(eq(creditNotes.id, creditNoteId), eq(creditNotes.orgId, orgId)));
  const cancelled = note?.status === CREDIT_NOTE_STATUS.CANCELLED;
  const [latest] = await db
    .select({
      status: submissions.status,
      errorMessage: submissions.errorMessage,
      errorCode: submissions.errorCode,
      attemptCount: submissions.attemptCount,
      hasResponse: sql<boolean>`${submissions.responseJson} is not null`,
    })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, orgId),
        eq(submissions.creditNoteId, creditNoteId),
      ),
    )
    // A confirmed row wins over a newer failed one.
    .orderBy(
      sql`${submissions.status} = ${STATUS.CONFIRMED} desc`,
      desc(submissions.createdAt),
    )
    .limit(1);
  if (!latest) return null;

  const tInvoices = await getTranslations("invoices");
  if (cancelled) {
    return sendOutcome(latest) === "unclear" ? (
      <Alert>{tInvoices("cancelledMaybeSent")}</Alert>
    ) : null;
  }
  // With sending off nothing was refused: the failure is history.
  if (!isDirectSubmissionEnabled() || latest.status !== STATUS.FAILED) {
    return null;
  }

  const t = await getTranslations("creditNotes");
  return (
    <Alert>
      {t("submissionFailed", {
        error: storedErrorText(latest.errorMessage ?? "", tInvoices),
      })}
    </Alert>
  );
}

function Alert({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="rounded-lg bg-error/10 px-3 py-2 text-sm text-error flex items-start gap-2"
    >
      <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
