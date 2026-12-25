import { and, desc, eq, ne, or, gt, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
} from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";
import { ACTIVITY_TYPE, type EntityType } from "@/lib/entities";
import type { Db } from "@opentab/db";
import {
  lockSendable,
  targetColumns,
  targetEntity,
  targetWhere,
  UNSENDABLE_INVOICE_STATUSES,
  type SubmissionTarget,
} from "./submission-target";

export { UNSENDABLE_INVOICE_STATUSES };
import {
  DOCUMENT_NOT_SENDABLE_CODE,
  SEND_ALREADY_CONFIRMED_CODE,
  SEND_CHECK_FAILED_CODE,
  SEND_IN_PROGRESS_CODE,
  SEND_NEEDS_CHECK_CODE,
  VOIDED_DURING_SEND_CODE,
} from "@/lib/config";
import { currentCopies, sendOutcome } from "./send-outcome";
import type { SubmitInvoiceResult } from "./submit-invoice";
import {
  SEND_UNCLEAR_CODE,
  type FindSentResult,
  type Integration,
  type IntegrationInvoiceInput,
} from "@opentab/country-kit";

/** The result of a send refused because the document is cancelled or a draft. */
export function notSendableResult(kind: string): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    errorCode: DOCUMENT_NOT_SENDABLE_CODE,
    error: "A cancelled or draft document cannot be sent",
  };
}

/** Runs `fn` in one transaction: the shared pool (old callers) or `inOrg`. */
export type Run = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;

/** `Run` on the shared pool, for the callers that still use it. */
export const runOnSharedDb: Run = (fn) =>
  db.transaction((tx) => fn(tx as unknown as Db));

/** The issuer tax ID an attempt was sent under: a lookup asks with it, not with today's value. */
export interface SentIssuer {
  taxId: string;
  country: string | null;
  /** Non-secret identity of the account that sent (environment, keyed hash of the user). */
  account: string | null;
}

export function sentIssuerOf(
  taxId: string | null | undefined,
  country: string | null,
  integration?: Integration,
  credentials?: unknown,
): SentIssuer | null {
  const account = integration?.accountOf?.(credentials) ?? null;
  return taxId ? { taxId, country, account } : null;
}

/**
 * The lookup as the send was made: with the tax ID that was sent. "Not found"
 * holds only under the same tax ID and account; else, and for an attempt that
 * stored nothing, it is unknown. "Found" always counts.
 */
export async function findSentAs(
  integration: Integration,
  input: IntegrationInvoiceInput,
  sent: SentIssuer | undefined,
): Promise<FindSentResult> {
  if (!sent) return { state: "unknown" };
  const found = await integration.findSent!({ ...input, orgTaxId: sent.taxId });
  if (found.state !== "not_found") return found;
  return cannotClear(integration, input, sent) ? { state: "unknown" } : found;
}

/** True when "not found" can never hold for this attempt (other tax ID or account, no stored issuer): a person must ask the authority. */
export function cannotClear(
  integration: Integration,
  input: IntegrationInvoiceInput,
  sent: SentIssuer | undefined,
): boolean {
  if (!sent) return true;
  const now = integration.accountOf?.(input.credentials) ?? null;
  return input.orgTaxId !== sent.taxId || now !== (sent.account ?? null);
}

/** The request proof of an attempt, keeping the issuer key (the key is read by the lookup only). */
export function requestWithIssuer(
  payload: unknown,
  issuer: SentIssuer | null,
): Record<string, unknown> | null {
  const base = (payload ?? null) as Record<string, unknown> | null;
  return issuer ? { ...base, sentIssuer: issuer } : base;
}

/** Clears the error of an earlier attempt when a row ends confirmed. */
export const NO_ERROR = { errorCode: null, errorMessage: null } as const;

const log = createLogger("country-retry-check");

/** The activity writer, as far as this file uses it (injected by the caller). */
type RecordActivity = (
  db: Db,
  entry: {
    orgId: string;
    entityType: EntityType;
    entityId: string;
    userId: string | null;
    type: typeof ACTIVITY_TYPE.MYDATA_CONFIRMED;
    payload: Record<string, unknown>;
  },
) => Promise<void>;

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
export async function gateRetry(
  tx: Db,
  orgId: string,
  target: SubmissionTarget,
  kind: string,
  canCheck: boolean,
  token: Date,
): Promise<RetryGate> {
  const attempts = await tx
    .select({
      id: submissions.id,
      kind: submissions.kind,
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
        targetWhere(target),
        eq(submissions.kind, kind),
        or(
          ne(submissions.status, STATUS.FAILED),
          gt(submissions.attemptCount, 0),
        ),
      ),
    )
    .orderBy(desc(submissions.createdAt));
  // The copy the authority holds, not only the newest row: an older confirmed attempt counts.
  const [last] = currentCopies(attempts);
  if (!last || last.status === STATUS.CANCELLED) return { action: "send" };
  if (last.status === STATUS.CONFIRMED) {
    return { action: "refuse", result: alreadyConfirmedResult(kind) };
  }
  // A send goes out only from a state known as safe; any other (a running or
  // stated one, a status added later) is refused.
  if (sendOutcome(last) === "refused") return { action: "send" };
  const checkable =
    last.status === STATUS.FAILED ||
    (last.status === STATUS.PENDING && last.stale);
  if (!checkable) return { action: "refuse", result: inProgressResult(kind) };
  if (!canCheck) return { action: "refuse", result: needsCheckResult(kind) };

  const claimed = await tx
    .update(submissions)
    .set({ status: STATUS.PENDING, createdAt: token, updatedAt: token })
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

function needsCheckResult(kind: string): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    errorCode: SEND_NEEDS_CHECK_CODE,
    error: "No later check can tell whether this document was sent",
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
  | { outcome: "confirmed"; externalId: string; voided: boolean }
  | { outcome: "send" }
  | { outcome: "unknown"; stuck: boolean }
  | { outcome: "taken" };

/**
 * Asks the integration if the claimed attempt already reached the authority.
 * Found: CONFIRMED, no send. Not found: stays claimed. Unknown: back to failed
 * (still unclear), no send.
 */
async function resolveClaimed(args: {
  integration: Integration;
  input: IntegrationInvoiceInput;
  submissionId: string;
  /** The claim this call made: only a row still carrying it may be written. */
  token: Date;
  orgId: string;
  target: SubmissionTarget;
  run: Run;
  credId: string | undefined;
  userId: string | null;
  /** Writes the activity entry for a confirmed send. */
  record: RecordActivity;
}): Promise<CheckOutcome> {
  const { integration, submissionId, orgId, target, run } = args;
  let found: FindSentResult;
  let sent: SentIssuer | undefined;
  let threw = false;
  try {
    sent = await run(async (tx) => {
      const [stored] = await tx
        .select({ requestJson: submissions.requestJson })
        .from(submissions)
        .where(eq(submissions.id, submissionId));
      return (stored?.requestJson as { sentIssuer?: SentIssuer } | null)
        ?.sentIssuer;
    });
    found = await findSentAs(integration, args.input, sent);
  } catch {
    // Codes only: the error text can carry hosts or document data.
    log.warn("check threw", { orgId, kind: integration.kind });
    threw = true;
    found = { state: "unknown" };
  }

  const row = ownClaim(submissionId, orgId, args.token);

  if (found.state === "not_found") return { outcome: "send" };

  if (found.state === "unknown") {
    const mine = await run((tx) => backToUnclear(tx, row));
    return mine
      ? {
          outcome: "unknown",
          // A lookup that threw may work later; only a settled doubt needs a person.
          stuck:
            !threw &&
            (found.stuck === true ||
              cannotClear(integration, args.input, sent)),
        }
      : { outcome: "taken" };
  }

  // The confirmation, the credential stamp and the activity share one transaction.
  const voided = await run(async (tx) => {
    const mine = await tx
      .update(submissions)
      .set({
        status: STATUS.CONFIRMED,
        externalId: found.externalId,
        qrUrl: found.qrUrl ?? null,
        requestJson: requestWithIssuer(
          found.documentType ? { documentType: found.documentType } : null,
          sent ?? null,
        ),
        responseJson: null,
        errorCode: null,
        errorMessage: null,
        attemptCount: 1,
        submittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(row)
      .returning({ id: submissions.id });
    if (mine.length === 0) return null;
    if (args.credId) {
      await tx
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
      await args.record(tx, {
        orgId,
        ...targetEntity(target),
        userId: args.userId,
        type: ACTIVITY_TYPE.MYDATA_CONFIRMED,
        payload: {
          kind: integration.kind,
          submissionId,
          externalId: found.externalId,
        },
      });
    }
    return "documentId" in target
      ? (await documentStatus(tx, orgId, target.documentId)) === "void"
      : false;
  });
  if (voided === null) return { outcome: "taken" };
  return { outcome: "confirmed", externalId: found.externalId, voided };
}

/** The attempt row while it still carries this call's claim. */
export function ownClaim(id: string, orgId: string, token: Date) {
  return and(
    eq(submissions.id, id),
    eq(submissions.orgId, orgId),
    eq(submissions.status, STATUS.PENDING),
    eq(submissions.updatedAt, token),
  );
}

/** The claimed attempt goes back to unclear; false when the claim is no longer this call's. */
async function backToUnclear(tx: Db, own: SQL | undefined): Promise<boolean> {
  const rows = await tx
    .update(submissions)
    .set({
      status: STATUS.FAILED,
      errorCode: SEND_UNCLEAR_CODE,
      attemptCount: 1,
      updatedAt: new Date(),
    })
    .where(own)
    .returning({ id: submissions.id });
  return rows.length > 0;
}

async function documentStatus(db: Db, orgId: string, documentId: string) {
  const [doc] = await db
    .select({ status: documents.status })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.orgId, orgId)));
  return doc?.status;
}

/**
 * Never sends a confirmed invoice again, even if a newer failed row follows.
 * Returns the refusal result, or null. Runs before preflight so a refused call
 * writes no row.
 */
export async function refuseIfConfirmed(
  run: Run,
  orgId: string,
  target: SubmissionTarget,
  kind: string,
): Promise<SubmitInvoiceResult | null> {
  const [confirmed] = await run((tx) =>
    tx
      .select({ id: submissions.id })
      .from(submissions)
      .where(
        and(
          eq(submissions.orgId, orgId),
          targetWhere(target),
          eq(submissions.kind, kind),
          eq(submissions.status, STATUS.CONFIRMED),
        ),
      )
      .limit(1),
  );
  if (!confirmed) return null;
  log.info("send refused: already confirmed", { kind });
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
  /** The lookup input: an invoice whose integration can look it up. */
  input?: IntegrationInvoiceInput;
  run: Run;
  orgId: string;
  countryCode: string;
  target: SubmissionTarget;
  credId: string | undefined;
  userId: string | null;
  record: RecordActivity;
  /** The issuer tax ID of this send, stored with the attempt when it opens. */
  issuer?: SentIssuer | null;
  /** Runs in the transaction that opens (or reopens) the row, so a failure leaves no pending attempt. */
  opened?: (db: Db, submissionId: string) => Promise<void>;
}): Promise<
  | { done: SubmitInvoiceResult }
  | { done?: undefined; submissionId: string; token: Date }
> {
  const { integration, orgId, target, run } = args;
  const kind = integration.kind;
  const token = new Date();
  // A lookup finds invoices only: a credit note has none, so it has no input.
  const canCheck = Boolean(integration.findSent && args.input);
  const opened = await run(async (tx): Promise<Opened> => {
    if (!(await lockSendable(tx, orgId, target))) {
      return { done: notSendableResult(kind) };
    }
    const gate = await gateRetry(tx, orgId, target, kind, canCheck, token);
    if (gate.action === "refuse") {
      log.info("send refused", {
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
        ...targetColumns(target),
        status: STATUS.PENDING,
        requestJson: requestWithIssuer(null, args.issuer ?? null),
        createdAt: token,
        updatedAt: token,
      })
      .returning({ id: submissions.id });
    await args.opened?.(tx, row.id);
    return { submissionId: row.id };
  });
  if ("done" in opened) return opened;
  if ("submissionId" in opened) return { ...opened, token };
  // Only a send with a lookup input is ever claimed for a check.
  if (!args.input) throw new Error("claimed a send that cannot be checked");

  const submissionId = opened.check;
  const checked = await resolveClaimed({
    ...args,
    input: args.input,
    submissionId,
    token,
  });
  const taken = { done: inProgressResult(kind) };
  if (checked.outcome === "send") {
    const own = ownClaim(submissionId, orgId, token);
    const stillSendable = await run(async (tx) => {
      const ok = await lockSendable(tx, orgId, target);
      const mine = await tx
        .select({ id: submissions.id })
        .from(submissions)
        .where(own);
      if (mine.length === 0) return "taken";
      if (ok) {
        await args.opened?.(tx, submissionId);
        await tx
          .update(submissions)
          .set({ requestJson: requestWithIssuer(null, args.issuer ?? null) })
          .where(own);
      } else await backToUnclear(tx, own);
      return ok ? "send" : "void";
    });
    if (stillSendable === "send") return { submissionId, token };
    // Voided during the check: back to unclear, nothing is sent.
    return stillSendable === "taken"
      ? taken
      : { done: notSendableResult(kind) };
  }
  if (checked.outcome === "confirmed") {
    if (checked.voided) {
      return {
        done: {
          ...inProgressResult(kind),
          submissionId,
          externalId: checked.externalId,
          errorCode: VOIDED_DURING_SEND_CODE,
          error: "Voided while sent: cancel the copy",
        },
      };
    }
    return {
      done: { kind, ok: true, submissionId, externalId: checked.externalId },
    };
  }
  if (checked.outcome === "taken") return taken;
  return {
    done: {
      kind,
      ok: false,
      submissionId,
      errorCode: checked.stuck ? SEND_NEEDS_CHECK_CODE : SEND_CHECK_FAILED_CODE,
      error: "Could not check whether the invoice was already sent",
    },
  };
}
