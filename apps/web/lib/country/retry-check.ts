import { and, desc, eq, ne, or, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  creditNotes,
  CREDIT_NOTE_STATUS,
  invoices,
  INVOICE_STATUS,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
} from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import {
  DOCUMENT_NOT_SENDABLE_CODE,
  SEND_ALREADY_CONFIRMED_CODE,
  SEND_CHECK_FAILED_CODE,
  SEND_IN_PROGRESS_CODE,
} from "@/lib/config";
import type { SubmitInvoiceResult } from "./submit-invoice";
import {
  SEND_UNCLEAR_CODE,
  type FindSentResult,
  type Integration,
  type IntegrationInvoiceInput,
} from "@opentab/country-kit";

/** The document a send belongs to. */
export type SendTarget = { invoiceId: string } | { creditNoteId: string };

const targetId = (target: SendTarget) =>
  "invoiceId" in target ? target.invoiceId : target.creditNoteId;

const targetColumn = (target: SendTarget) =>
  "invoiceId" in target
    ? eq(submissions.invoiceId, target.invoiceId)
    : eq(submissions.creditNoteId, target.creditNoteId);

/** A cancelled or draft invoice is never sent. */
export const UNSENDABLE_INVOICE_STATUSES: number[] = [
  INVOICE_STATUS.CANCELLED,
  INVOICE_STATUS.DRAFT,
];

/** The result of a send refused because the document is cancelled or a draft. */
export function notSendableResult(kind: string): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    errorCode: DOCUMENT_NOT_SENDABLE_CODE,
    error: "A cancelled or draft document cannot be sent",
  };
}

/** A cancelled or draft credit note is never sent. */
export const UNSENDABLE_CREDIT_NOTE_STATUSES: number[] = [
  CREDIT_NOTE_STATUS.CANCELLED,
  CREDIT_NOTE_STATUS.DRAFT,
];

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Locks the document row and says whether it can still be sent. A cancel waits
 * for the lock, so after this returns true inside a transaction no cancel can
 * land before the attempt row is written.
 */
async function lockSendable(
  tx: Tx,
  orgId: string,
  target: SendTarget,
): Promise<boolean> {
  if ("creditNoteId" in target) {
    const [row] = await tx
      .select({ status: creditNotes.status })
      .from(creditNotes)
      .where(
        and(
          eq(creditNotes.id, target.creditNoteId),
          eq(creditNotes.orgId, orgId),
        ),
      )
      .for("update");
    return (
      row !== undefined && !UNSENDABLE_CREDIT_NOTE_STATUSES.includes(row.status)
    );
  }
  const [row] = await tx
    .select({ status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.id, target.invoiceId), eq(invoices.orgId, orgId)))
    .for("update");
  return row !== undefined && !UNSENDABLE_INVOICE_STATUSES.includes(row.status);
}

/** Clears the error of an earlier attempt when a row ends confirmed. */
export const NO_ERROR = { errorCode: null, errorMessage: null } as const;

const log = createLogger("country-retry-check");

/** The activity writer, as far as this file uses it (injected by the caller). */
type RecordActivity = (entry: {
  orgId: string;
  entityType: typeof ENTITY_TYPE.INVOICE;
  entityId: string;
  userId: string | null;
  type: typeof ACTIVITY_TYPE.MYDATA_CONFIRMED;
  payload: Record<string, unknown>;
}) => Promise<void>;

/** A send with no answer for 15 minutes counts as unclear. */
const staleSql = sql`${submissions.updatedAt} < now() - interval '15 minutes'`;

type RetryGate =
  | { action: "send" }
  | { action: "check"; submissionId: string }
  | { action: "refuse"; result: SubmitInvoiceResult };

/**
 * Decides how a (re)send starts from the latest non-preflight attempt, inside
 * the transaction that holds the document lock: two sends at once cannot both
 * read "no attempt". Unclear = failed with no clear answer, or pending over 15
 * minutes. With a lookup (`canCheck`) one update claims the unclear attempt for
 * a check; without one it is refused, as is a send still running. A confirmed
 * attempt is never sent again.
 */
async function gateRetry(
  tx: Tx,
  orgId: string,
  target: SendTarget,
  kind: string,
  canCheck: boolean,
): Promise<RetryGate> {
  const [last] = await tx
    .select({
      id: submissions.id,
      status: submissions.status,
      attemptCount: submissions.attemptCount,
      errorCode: submissions.errorCode,
      hasResponse: sql<boolean>`${submissions.responseJson} is not null`,
      stale: sql<boolean>`${staleSql}`,
    })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, orgId),
        targetColumn(target),
        eq(submissions.kind, kind),
        or(
          ne(submissions.status, STATUS.FAILED),
          gt(submissions.attemptCount, 0),
        ),
      ),
    )
    .orderBy(desc(submissions.createdAt))
    .limit(1);
  if (!last) return { action: "send" };
  if (last.status === STATUS.CONFIRMED) {
    return { action: "refuse", result: alreadyConfirmedResult(kind) };
  }

  const unclearFailure =
    last.status === STATUS.FAILED &&
    (last.errorCode === SEND_UNCLEAR_CODE ||
      (last.errorCode === null && !last.hasResponse));
  const stalePending = last.status === STATUS.PENDING && last.stale;
  const running = last.status === STATUS.PENDING && !last.stale;
  if (!running && !unclearFailure && !stalePending) return { action: "send" };
  if (running || !canCheck) {
    return { action: "refuse", result: inProgressResult(kind) };
  }

  const claimed = await tx
    .update(submissions)
    .set({
      status: STATUS.PENDING,
      createdAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(submissions.id, last.id),
        eq(submissions.orgId, orgId),
        or(
          eq(submissions.status, STATUS.FAILED),
          and(eq(submissions.status, STATUS.PENDING), staleSql),
        ),
      ),
    )
    .returning({ id: submissions.id });
  return claimed.length === 0
    ? { action: "refuse", result: inProgressResult(kind) }
    : { action: "check", submissionId: last.id };
}

function inProgressResult(kind: string): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    errorCode: SEND_IN_PROGRESS_CODE,
    error: "A send of this document is already in progress or unclear",
  };
}

function alreadyConfirmedResult(kind: string): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    errorCode: SEND_ALREADY_CONFIRMED_CODE,
    error: "This document is already confirmed",
  };
}

type CheckOutcome =
  | { outcome: "confirmed"; externalId: string }
  | { outcome: "send" }
  | { outcome: "unknown" };

/**
 * Asks the integration if the claimed attempt already reached the authority.
 * Found: CONFIRMED, no send. Not found: stays claimed. Unknown: back to failed
 * (still unclear), no send.
 */
async function resolveClaimed(args: {
  integration: Integration;
  input: IntegrationInvoiceInput;
  submissionId: string;
  orgId: string;
  invoiceId: string;
  credId: string | undefined;
  userId: string | null;
  /** Writes the activity entry for a confirmed send. */
  record: RecordActivity;
}): Promise<CheckOutcome> {
  const { integration, submissionId, orgId, invoiceId } = args;
  let found: FindSentResult;
  try {
    found = await integration.findSent!(args.input);
  } catch {
    // Codes only: the error text can carry hosts or document data.
    log.warn("check threw", { invoiceId, orgId, kind: integration.kind });
    found = { state: "unknown" };
  }

  const row = and(
    eq(submissions.id, submissionId),
    eq(submissions.orgId, orgId),
  );

  if (found.state === "not_found") return { outcome: "send" };

  if (found.state === "unknown") {
    await db
      .update(submissions)
      .set({
        status: STATUS.FAILED,
        errorCode: SEND_UNCLEAR_CODE,
        attemptCount: 1,
        updatedAt: new Date(),
      })
      .where(row);
    return { outcome: "unknown" };
  }

  await db
    .update(submissions)
    .set({
      status: STATUS.CONFIRMED,
      externalId: found.externalId,
      qrUrl: found.qrUrl ?? null,
      requestJson: found.documentType
        ? { documentType: found.documentType }
        : null,
      responseJson: null,
      errorCode: null,
      errorMessage: null,
      attemptCount: 1,
      submittedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(row);
  if (args.credId) {
    await db
      .update(countryIntegrationCredentials)
      .set({ lastValidatedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(countryIntegrationCredentials.id, args.credId),
          eq(countryIntegrationCredentials.orgId, orgId),
        ),
      );
  }
  if (integration.kind === "mydata") {
    await args.record({
      orgId,
      entityType: ENTITY_TYPE.INVOICE,
      entityId: invoiceId,
      userId: args.userId,
      type: ACTIVITY_TYPE.MYDATA_CONFIRMED,
      payload: {
        kind: integration.kind,
        submissionId,
        externalId: found.externalId,
      },
    });
  }
  return { outcome: "confirmed", externalId: found.externalId };
}

/**
 * Never sends a confirmed invoice again, even if a newer failed row follows.
 * Returns the refusal result, or null. Runs before preflight so a refused call
 * writes no row.
 */
export async function refuseIfConfirmed(
  orgId: string,
  invoiceId: string,
  kind: string,
): Promise<SubmitInvoiceResult | null> {
  const [confirmed] = await db
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, orgId),
        eq(submissions.invoiceId, invoiceId),
        eq(submissions.kind, kind),
        eq(submissions.status, STATUS.CONFIRMED),
      ),
    )
    .limit(1);
  if (!confirmed) return null;
  log.info("send refused: already confirmed", { invoiceId, kind });
  return alreadyConfirmedResult(kind);
}

type Opened =
  { done: SubmitInvoiceResult } | { submissionId: string } | { check: string };

/**
 * Opens the row for a send. `done` holds the result when nothing is sent (found
 * at the authority, another send running or unclear, or the check failed); else
 * `submissionId` is the claimed unclear row or a new pending row. The lock, the
 * read of the last attempt and the insert share one transaction; the lookup of
 * a claimed attempt runs after it, with no transaction open.
 */
export async function openAttempt(args: {
  integration: Integration;
  /** The lookup input; needed for an invoice whose integration can look it up. */
  input?: IntegrationInvoiceInput;
  orgId: string;
  countryCode: string;
  target: SendTarget;
  credId: string | undefined;
  userId: string | null;
  record: RecordActivity;
}): Promise<
  { done: SubmitInvoiceResult } | { done?: undefined; submissionId: string }
> {
  const { integration, orgId, target } = args;
  const kind = integration.kind;
  // A lookup finds invoices only: a credit note has none.
  const canCheck = Boolean(
    integration.findSent && args.input && "invoiceId" in target,
  );
  const opened = await db.transaction(async (tx): Promise<Opened> => {
    if (!(await lockSendable(tx, orgId, target))) {
      return { done: notSendableResult(kind) };
    }
    const gate = await gateRetry(tx, orgId, target, kind, canCheck);
    if (gate.action === "refuse") {
      log.info("send refused", {
        target: targetId(target),
        kind,
        errorCode: gate.result.errorCode,
      });
      return { done: gate.result };
    }
    if (gate.action === "check") return { check: gate.submissionId };
    const [row] = await tx
      .insert(submissions)
      .values({
        orgId,
        countryCode: args.countryCode,
        kind,
        ...target,
        status: STATUS.PENDING,
      })
      .returning({ id: submissions.id });
    return { submissionId: row.id };
  });
  if (!("check" in opened)) return opened;
  // Only an invoice with a lookup is ever claimed for a check.
  if (!("invoiceId" in target) || !args.input) {
    throw new Error("claimed a send that cannot be checked");
  }

  const submissionId = opened.check;
  const { invoiceId } = target;
  const checked = await resolveClaimed({
    ...args,
    input: args.input,
    invoiceId,
    submissionId,
  });
  if (checked.outcome === "send") {
    if (await db.transaction((tx) => lockSendable(tx, orgId, target))) {
      return { submissionId };
    }
    // Cancelled during the check: back to unclear, nothing is sent.
    await db
      .update(submissions)
      .set({
        status: STATUS.FAILED,
        errorCode: SEND_UNCLEAR_CODE,
        attemptCount: 1,
        updatedAt: new Date(),
      })
      .where(
        and(eq(submissions.id, submissionId), eq(submissions.orgId, orgId)),
      );
    return { done: notSendableResult(kind) };
  }
  if (checked.outcome === "confirmed") {
    return {
      done: { kind, ok: true, submissionId, externalId: checked.externalId },
    };
  }
  return {
    done: {
      kind,
      ok: false,
      submissionId,
      errorCode: SEND_CHECK_FAILED_CODE,
      error: "Could not check whether the invoice was already sent",
    },
  };
}
