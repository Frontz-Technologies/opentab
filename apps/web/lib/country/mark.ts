import { and, eq, isNotNull, ne } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  inboxItems,
} from "@opentab/db/schema";

/** Why a person's answer about a send (or a new cancel) is refused. The capability layer turns it into a code. */
export type ResolutionReason =
  | "not_found"
  | "external_document"
  | "not_unclear"
  | "send_running"
  | "cancel_running"
  | "changed_elsewhere"
  | "lookup_failed"
  | "mark_invalid"
  | "mark_mismatch"
  | "mark_taken"
  | "mark_linked_elsewhere"
  | "too_soon"
  | "not_at_authority"
  | "nothing_to_cancel"
  | "mark_unverified"
  | "unknown_integration"
  | "no_credentials"
  | "no_lookup_input";

/** After this long a send with no answer may be judged: the authority can list a document late. */
export const UNCLEAR_AFTER_MINUTES = 15;

export class SubmissionRefusedError extends Error {
  constructor(readonly reason: ResolutionReason) {
    super(`Refused: ${reason}`);
    this.name = "SubmissionRefusedError";
  }
}

/** Refuses a MARK another attempt holds, or a source record linked to another document. A record with no link blocks nothing. */
export async function assertMarkFree(
  tx: Db,
  a: { orgId: string; documentId: string },
  mark: string,
  attemptId: string,
): Promise<void> {
  const [other] = await tx
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, a.orgId),
        eq(submissions.externalId, mark),
        ne(submissions.id, attemptId),
      ),
    )
    .limit(1);
  if (other) throw new SubmissionRefusedError("mark_taken");
  const [source] = await tx
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, a.orgId),
        eq(inboxItems.externalRef, mark),
        isNotNull(inboxItems.documentId),
        ne(inboxItems.documentId, a.documentId),
      ),
    )
    .limit(1);
  if (source) throw new SubmissionRefusedError("mark_linked_elsewhere");
}
