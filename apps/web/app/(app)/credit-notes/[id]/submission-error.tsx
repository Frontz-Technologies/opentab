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

/**
 * Why the tax authority does not have this credit note, when the last send
 * failed. A cancelled credit note has nothing left to fix: it shows nothing.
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
  if (!isDirectSubmissionEnabled()) return null;
  const [note] = await db
    .select({ status: creditNotes.status })
    .from(creditNotes)
    .where(and(eq(creditNotes.id, creditNoteId), eq(creditNotes.orgId, orgId)));
  if (note?.status === CREDIT_NOTE_STATUS.CANCELLED) return null;
  const [latest] = await db
    .select({
      status: submissions.status,
      errorMessage: submissions.errorMessage,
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
  if (latest?.status !== STATUS.FAILED) return null;

  const t = await getTranslations("creditNotes");
  const tInvoices = await getTranslations("invoices");
  return (
    <div
      role="alert"
      className="rounded-lg bg-error/10 px-3 py-2 text-sm text-error flex items-start gap-2"
    >
      <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
      <span>
        {t("submissionFailed", {
          error: storedErrorText(latest.errorMessage ?? "", tInvoices),
        })}
      </span>
    </div>
  );
}
