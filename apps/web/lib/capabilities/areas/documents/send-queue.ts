import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  jobOutbox,
} from "@opentab/db/schema";
import { copyWordOf, currentCopies, sendOutcome } from "@/lib/country";
import { enqueueInTx, QUEUE } from "@/lib/jobs";

/** Is a job of this task for this document already waiting for delivery? */
export async function waiting(
  db: Db,
  orgId: string,
  documentId: string,
  task: "send" | "cancel",
) {
  const [row] = await db
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.orgId, orgId),
        eq(jobOutbox.queue, QUEUE.SEND_DOCUMENT),
        isNull(jobOutbox.failedAt),
        sql`${jobOutbox.payload}->>'documentId' = ${documentId}`,
        sql`${jobOutbox.payload}->>'task' = ${task}`,
      ),
    )
    .limit(1);
  return !!row;
}

async function waitingIds(db: Db, orgId: string, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await db
    .select({ id: sql<string>`${jobOutbox.payload}->>'documentId'` })
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.orgId, orgId),
        eq(jobOutbox.queue, QUEUE.SEND_DOCUMENT),
        isNull(jobOutbox.failedAt),
        sql`${jobOutbox.payload}->>'task' = 'send'`,
        sql`${jobOutbox.payload}->>'documentId' in (${sql.join(
          ids.map((i) => sql`${i}`),
          sql`, `,
        )})`,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * The word of the copy at the tax authority for each search row, in order:
 * its attempt, else "pending" while a send job waits, else null.
 */
export async function copyWords(
  db: Db,
  orgId: string,
  rows: {
    doc: { id: string };
    copyStatus: number | null;
    copyUnclear: boolean;
  }[],
) {
  const queued = await waitingIds(
    db,
    orgId,
    rows.filter((r) => r.copyStatus === null).map((r) => r.doc.id),
  );
  return rows.map((r) =>
    r.copyStatus !== null
      ? copyWordOf(r.copyStatus, r.copyUnclear)
      : queued.has(r.doc.id)
        ? "pending"
        : null,
  );
}

/**
 * After a void, in the caller's transaction: queues the cancel when any
 * integration may hold a copy (confirmed, still running, or sent with no clear
 * answer). A document never sent, or refused everywhere, needs none. Reads the
 * attempts after the void, under the document's lock, so a send that opened an
 * attempt before it is seen and one that comes after is refused. With
 * `refuseStated` a copy only stated by a person queues nothing.
 */
export async function queueCancelIfSent(
  db: Db,
  orgId: string,
  documentId: string,
  userId: string | null,
  refuseStated = false,
): Promise<"queued" | "none" | "stated"> {
  const rows = await db
    .select({
      kind: submissions.kind,
      status: submissions.status,
      errorCode: submissions.errorCode,
      attemptCount: submissions.attemptCount,
      hasResponse: sql<boolean>`${submissions.responseJson} is not null`,
    })
    .from(submissions)
    .where(
      and(eq(submissions.orgId, orgId), eq(submissions.documentId, documentId)),
    )
    .orderBy(desc(submissions.createdAt), desc(submissions.id));
  const open = currentCopies(rows).filter(
    (r) => r.status !== STATUS.CANCELLED && sendOutcome(r) !== "refused",
  );
  if (open.length === 0) return "none";
  if (refuseStated && open.some((r) => r.status === STATUS.STATED)) {
    return "stated";
  }
  if (!(await waiting(db, orgId, documentId, "cancel"))) {
    await enqueueInTx(db, orgId, QUEUE.SEND_DOCUMENT, {
      orgId,
      documentId,
      userId,
      task: "cancel",
    });
  }
  return "queued";
}
