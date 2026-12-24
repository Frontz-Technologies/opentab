import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import {
  CANCEL_UNSUPPORTED_CODE,
  DIRECT_SUBMISSION_DISABLED_CODE,
  NO_CREDENTIALS_CODE,
} from "@/lib/config";

type RemoteCopyReason =
  "switched_off" | "no_credentials" | "no_cancel" | "failed" | "credit_note";

/** What cancelling here did to one copy the tax system confirmed. */
export type RemoteCopy =
  | { kind: string; cancelled: true }
  | { kind: string; cancelled: false; reason: RemoteCopyReason };

interface CancelAttempt {
  kind: string;
  ok: boolean;
  submissionId?: string;
  errorCode?: string;
}

type Document = { invoiceId: string } | { creditNoteId: string };

/** The integrations that hold a confirmed copy of the document. Read before cancelling: a cancel that works turns the copy into a cancelled one. */
export async function confirmedKinds(
  db: Db,
  orgId: string,
  document: Document,
): Promise<string[]> {
  const rows = await db
    .select({ kind: countryIntegrationSubmissions.kind })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        "invoiceId" in document
          ? eq(countryIntegrationSubmissions.invoiceId, document.invoiceId)
          : eq(
              countryIntegrationSubmissions.creditNoteId,
              document.creditNoteId,
            ),
        eq(
          countryIntegrationSubmissions.status,
          COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
        ),
      ),
    );
  return [...new Set(rows.map((r) => r.kind))];
}

function reasonOf(attempt: CancelAttempt): RemoteCopyReason {
  if (attempt.errorCode === NO_CREDENTIALS_CODE) return "no_credentials";
  if (attempt.errorCode === CANCEL_UNSUPPORTED_CODE) return "no_cancel";
  return "failed";
}

/** One entry per confirmed copy, from the kinds read before and what `cancelInvoiceOnPlugins` answered. */
export function remoteCopiesOf(
  kinds: string[],
  attempts: CancelAttempt[],
): RemoteCopy[] {
  const switchedOff = attempts.some(
    (a) => a.errorCode === DIRECT_SUBMISSION_DISABLED_CODE,
  );
  return kinds.map((kind): RemoteCopy => {
    const attempt = attempts.find((a) => a.kind === kind && a.submissionId);
    if (attempt?.ok) return { kind, cancelled: true };
    if (attempt) return { kind, cancelled: false, reason: reasonOf(attempt) };
    return {
      kind,
      cancelled: false,
      reason: switchedOff ? "switched_off" : "no_cancel",
    };
  });
}

/** The result of cancelling a credit note: OpenTab cancels it only here, so every confirmed copy stays valid at the tax system. */
export async function creditNoteCancelResult(
  db: Db,
  orgId: string,
  creditNoteId: string,
) {
  const kinds = await confirmedKinds(db, orgId, { creditNoteId });
  const remoteCopies: RemoteCopy[] = kinds.map((kind) => ({
    kind,
    cancelled: false,
    reason: "credit_note",
  }));
  return remoteCopies.length > 0
    ? { success: true as const, remoteCopies }
    : { success: true as const };
}
