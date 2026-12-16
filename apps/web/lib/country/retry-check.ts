import { and, desc, eq, ne, or, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
} from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import {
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
} from "@/lib/country/types";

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

export type RetryGate =
  | { action: "send" }
  | { action: "check"; submissionId: string }
  | { action: "refuse" };

/**
 * Decides how a (re)send starts. The latest real attempt (not a preflight
 * row) is "unclear" when it failed without a clear answer, or when it has
 * been pending for over 15 minutes. An unclear one is claimed with a single
 * update, so two clicks at once give one claim; the other gets `refuse`. A
 * pending row younger than 15 minutes also gives `refuse`.
 */
export async function gateRetry(
  orgId: string,
  invoiceId: string,
  kind: string,
): Promise<RetryGate> {
  const [last] = await db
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
        eq(submissions.invoiceId, invoiceId),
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
  if (last.status === STATUS.CONFIRMED) return { action: "refuse" };

  const unclearFailure =
    last.status === STATUS.FAILED &&
    (last.errorCode === SEND_UNCLEAR_CODE ||
      (last.errorCode === null && !last.hasResponse));
  const stalePending = last.status === STATUS.PENDING && last.stale;
  if (last.status === STATUS.PENDING && !last.stale) {
    return { action: "refuse" };
  }
  if (!unclearFailure && !stalePending) return { action: "send" };

  const claimed = await db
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
    ? { action: "refuse" }
    : { action: "check", submissionId: last.id };
}

export type CheckOutcome =
  | { outcome: "confirmed"; externalId: string }
  | { outcome: "send" }
  | { outcome: "unknown" };

/**
 * Asks the integration whether the claimed attempt already reached the
 * authority. Found: the row becomes CONFIRMED and nothing is sent. Not
 * found: the row stays claimed for the normal send. Unknown: the row goes
 * back to failed (and stays unclear), and nothing is sent.
 */
export async function resolveClaimed(args: {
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
 * A confirmed invoice is never sent again, even when a newer failed row
 * follows it. Gives the refusal result, or null when nothing is confirmed.
 * Runs before preflight so a refused call writes no row at all.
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
  return {
    kind,
    ok: false,
    errorCode: SEND_ALREADY_CONFIRMED_CODE,
    error: "This invoice is already confirmed",
  };
}

/**
 * Opens the row for a send. `done` is the result when nothing is to be sent
 * (found at the authority, another send running, or the check failed); otherwise
 * `submissionId` is the claimed unclear row, or a new pending row.
 */
export async function openAttempt(args: {
  integration: Integration;
  input: IntegrationInvoiceInput;
  orgId: string;
  countryCode: string;
  invoiceId: string;
  credId: string | undefined;
  userId: string | null;
  record: RecordActivity;
}): Promise<
  { done: SubmitInvoiceResult } | { done?: undefined; submissionId: string }
> {
  const { integration, orgId, invoiceId } = args;
  const kind = integration.kind;
  const gate = integration.findSent
    ? await gateRetry(orgId, invoiceId, kind)
    : ({ action: "send" } as const);
  if (gate.action === "send") {
    const [row] = await db
      .insert(submissions)
      .values({
        orgId,
        countryCode: args.countryCode,
        kind,
        invoiceId,
        status: STATUS.PENDING,
      })
      .returning({ id: submissions.id });
    return { submissionId: row.id };
  }
  if (gate.action === "refuse") {
    log.info("send refused: another one is in progress", { invoiceId, kind });
    return {
      done: {
        kind,
        ok: false,
        errorCode: SEND_IN_PROGRESS_CODE,
        error: "A send of this invoice is already in progress",
      },
    };
  }
  const submissionId = gate.submissionId;
  const checked = await resolveClaimed({ ...args, submissionId });
  if (checked.outcome === "send") return { submissionId };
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
