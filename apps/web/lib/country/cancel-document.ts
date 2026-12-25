import { and, desc, eq, or, sql } from "drizzle-orm";
import { SEND_UNCLEAR_CODE, type Integration } from "@opentab/country-kit";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  organisations,
} from "@opentab/db/schema";
import { getCountryProvider } from "@/lib/country";
import {
  CANCEL_FAILED_CODE,
  CANCEL_IN_PROGRESS_CODE,
  CANCEL_NOT_VOID_CODE,
  CANCEL_UNSUPPORTED_CODE,
  DIRECT_SUBMISSION_DISABLED_CODE,
  MARK_UNVERIFIED_CODE,
  SEND_ABSENT_CONFIRMED_CODE,
  DOCUMENT_KIND_NOT_SUPPORTED_CODE,
  DOCUMENT_NOT_FOUND_CODE,
  NO_CREDENTIALS_CODE,
  SEND_IN_PROGRESS_CODE,
  SEND_NEEDS_CHECK_CODE,
  isDirectSubmissionEnabled,
} from "@/lib/config";
import { createLogger } from "@/lib/logging";
import { assertOutsideTenantScope, type inOrg } from "@/lib/tenancy";
import { refuseExternalCancel } from "./external-invoice-refusal";
import { loadCredentials } from "./load-credentials";
import { sendOutcome } from "./send-outcome";
import {
  cannotClear,
  findSentAs,
  type Run,
  type SentIssuer,
} from "./retry-check";
import { lookupInput } from "./submit-document";
import type { SubmitInvoiceResult } from "./submit-invoice";

const log = createLogger("country-cancel-document");

/** A send or cancel with no answer for 15 minutes counts as unclear. */
const staleSql = sql`${submissions.updatedAt} < now() - interval '15 minutes'`;

/** One confirmed copy at an integration, with what its cancel needs. */
interface Copy {
  id: string;
  externalId: string;
  /** A cancel of this copy runs or was lost, and is not yet stale. */
  cancelling: boolean;
  /** A send of this copy runs or is unclear: nothing to cancel yet, the answer says so. */
  hold: string | null;
  credentials: { configJson: unknown } | undefined;
  /** A person stated this MARK and no lookup confirmed it: it is never cancelled. */
  unverified: boolean;
}

/** Everything the cancel reads, in one scope; the integration call needs no more. */
async function load(db: Db, orgId: string, documentId: string) {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const [doc] = await db
    .select({
      kind: documents.kind,
      status: documents.status,
      issuer: documents.issuer,
    })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.orgId, orgId)));
  const provider = getCountryProvider(org?.countryCode ?? null);
  const copies = new Map<string, Copy>();
  if (!org || !doc) return { provider, doc: null, copies, external: null };
  const external = await refuseExternalCancel(db, { documentId }, orgId);
  const rows = await db
    .select({
      id: submissions.id,
      kind: submissions.kind,
      status: submissions.status,
      externalId: submissions.externalId,
      errorCode: submissions.errorCode,
      attemptCount: submissions.attemptCount,
      hasResponse: sql<boolean>`${submissions.responseJson} is not null`,
      stale: sql<boolean>`${staleSql}`,
      unverified: sql<boolean>`${submissions.requestJson}->'resolution'->>'verified' = 'false'`,
    })
    .from(submissions)
    .where(
      and(eq(submissions.orgId, orgId), eq(submissions.documentId, documentId)),
    )
    .orderBy(desc(submissions.createdAt));
  for (const row of rows) {
    if (copies.has(row.kind)) continue;
    const held =
      row.status === STATUS.CONFIRMED || row.status === STATUS.CANCELLING;
    const running = row.status === STATUS.PENDING && !row.stale;
    let hold: string | null = null;
    if (!held && running) hold = SEND_IN_PROGRESS_CODE;
    else if (
      !held &&
      row.status !== STATUS.CANCELLED &&
      sendOutcome(row) === "unclear"
    ) {
      hold = SEND_UNCLEAR_CODE;
    }
    if (!held && !hold) continue;
    copies.set(row.kind, {
      id: row.id,
      externalId: row.externalId ?? "",
      cancelling: row.status === STATUS.CANCELLING && !row.stale,
      hold,
      credentials: await loadCredentials(db, orgId, provider.code, row.kind),
      unverified: row.status === STATUS.CONFIRMED && !!row.unverified,
    });
  }
  return { provider, doc, copies, external };
}

/** Takes the copy for one cancel: under the document's row lock no send runs, and one update moves it to cancelling. */
async function claim(
  db: Db,
  orgId: string,
  documentId: string,
  id: string,
): Promise<{ code: string } | { token: Date }> {
  await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.orgId, orgId)))
    .for("update");
  const [sending] = await db
    .select({ id: submissions.id })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, orgId),
        eq(submissions.documentId, documentId),
        eq(submissions.status, STATUS.PENDING),
        sql`not (${staleSql})`,
      ),
    )
    .limit(1);
  if (sending) return { code: SEND_IN_PROGRESS_CODE };
  const token = new Date();
  const taken = await db
    .update(submissions)
    .set({ status: STATUS.CANCELLING, updatedAt: token })
    .where(
      and(
        eq(submissions.id, id),
        eq(submissions.orgId, orgId),
        sql`(${submissions.status} = ${STATUS.CONFIRMED} or (${submissions.status} = ${STATUS.CANCELLING} and ${staleSql}))`,
      ),
    )
    .returning({ id: submissions.id });
  return taken.length > 0 ? { token } : { code: CANCEL_IN_PROGRESS_CODE };
}

/** The issuer and account the send was made under, as the attempt stored them. */
async function storedIssuer(db: Db, id: string) {
  const [row] = await db
    .select({ requestJson: submissions.requestJson })
    .from(submissions)
    .where(eq(submissions.id, id));
  return (row?.requestJson as { sentIssuer?: SentIssuer } | null)?.sentIssuer;
}

const NOTHING_TO_CANCEL = "NOTHING_TO_CANCEL";

/**
 * A send of a now void invoice got no clear answer: claim the row with a token
 * (as a resend does), ask the authority, and write only where the claim still
 * holds. Found: stored as confirmed (null, so the cancel goes on). Not found:
 * nothing to cancel. Unknown: the send stays unclear, the caller tries later.
 * A row somebody else holds answers "in progress".
 */
async function settleUnclear(
  run: Run,
  integration: Integration,
  copy: Copy,
  orgId: string,
  documentId: string,
): Promise<string | null> {
  const credentials = copy.credentials!.configJson;
  const token = new Date();
  const own = and(
    eq(submissions.id, copy.id),
    eq(submissions.orgId, orgId),
    eq(submissions.status, STATUS.PENDING),
    eq(submissions.updatedAt, token),
  );
  const claimed = await run((db) =>
    db
      .update(submissions)
      .set({ status: STATUS.PENDING, updatedAt: token })
      .where(
        and(
          eq(submissions.id, copy.id),
          eq(submissions.orgId, orgId),
          or(
            eq(submissions.status, STATUS.FAILED),
            and(eq(submissions.status, STATUS.PENDING), staleSql),
          ),
        ),
      )
      .returning({ id: submissions.id }),
  );
  if (claimed.length === 0) return SEND_IN_PROGRESS_CODE;
  const [input, sent] = await run(async (db) => [
    await lookupInput(db, orgId, documentId, credentials),
    await storedIssuer(db, copy.id),
  ]);
  assertOutsideTenantScope("The lookup");
  let threw = false;
  const found = input
    ? await findSentAs(integration, input, sent).catch(() => {
        threw = true;
        return null;
      })
    : null;
  const settled =
    found?.state === "found"
      ? {
          status: STATUS.CONFIRMED,
          externalId: found.externalId,
          qrUrl: found.qrUrl ?? null,
          errorCode: null,
          errorMessage: null,
          attemptCount: 1,
          submittedAt: new Date(),
          updatedAt: new Date(),
        }
      : {
          status: STATUS.FAILED,
          // A complete "not found" is final: the notice must not stay for good.
          errorCode:
            found?.state === "not_found"
              ? SEND_ABSENT_CONFIRMED_CODE
              : SEND_UNCLEAR_CODE,
          attemptCount: 1,
          updatedAt: new Date(),
        };
  const written = await run((db) =>
    db
      .update(submissions)
      .set(settled)
      .where(own)
      .returning({ id: submissions.id }),
  );
  if (written.length === 0) return SEND_IN_PROGRESS_CODE;
  if (found?.state === "found") {
    copy.externalId = found.externalId;
    return null;
  }
  if (found?.state === "not_found") return NOTHING_TO_CANCEL;
  // A lookup that threw may work later; only a settled doubt needs a person.
  const stuck =
    found?.state === "unknown" && found.stuck === true
      ? true
      : !threw && !!input && cannotClear(integration, input, sent);
  return !input || stuck ? SEND_NEEDS_CHECK_CODE : SEND_UNCLEAR_CODE;
}

const refused = (errorCode: string, error: string): SubmitInvoiceResult[] => [
  { kind: "unknown", ok: false, errorCode, error },
];

/**
 * Cancels a void invoice at every integration that holds a confirmed copy, one
 * cancel per copy at a time and none while a send runs. Reads and writes run in
 * short `inOrg` scopes; the integration call runs with no scope open.
 */
export async function cancelDocument(
  args: { orgId: string; documentId: string; userId: string | null },
  deps: { inOrg: typeof inOrg },
): Promise<SubmitInvoiceResult[]> {
  const { orgId, documentId, userId } = args;
  const run: Run = (fn) => deps.inOrg({ orgId, userId }, fn);
  const { provider, doc, copies, external } = await run((db) =>
    load(db, orgId, documentId),
  );
  if (!doc) return refused(DOCUMENT_NOT_FOUND_CODE, "Not found");
  if (doc.kind !== "invoice") {
    return refused(
      DOCUMENT_KIND_NOT_SUPPORTED_CODE,
      "Only an invoice is cancelled",
    );
  }
  if (external) return external;
  if (provider.integrations.length === 0) return [];
  if (!isDirectSubmissionEnabled()) {
    return refused(
      DIRECT_SUBMISSION_DISABLED_CODE,
      "Direct submission is turned off",
    );
  }
  if (doc.status !== "void") {
    return refused(CANCEL_NOT_VOID_CODE, "Only a void invoice is cancelled");
  }

  const results: SubmitInvoiceResult[] = [];
  for (const integration of provider.integrations) {
    const copy = copies.get(integration.kind);
    if (!copy) continue;
    const fail = (errorCode: string, error?: string) =>
      results.push({
        kind: integration.kind,
        ok: false,
        submissionId: copy.id,
        errorCode,
        error,
      });
    const { cancel } = integration;
    let hold = copy.hold;
    if (hold === SEND_UNCLEAR_CODE) {
      if (!integration.findSent) hold = SEND_NEEDS_CHECK_CODE;
      else if (!copy.credentials) hold = NO_CREDENTIALS_CODE;
      else
        hold = await settleUnclear(run, integration, copy, orgId, documentId);
      if (hold === NOTHING_TO_CANCEL) continue;
    }
    if (hold) {
      fail(hold, "A send of this invoice is running or unclear");
    } else if (copy.unverified) {
      fail(
        MARK_UNVERIFIED_CODE,
        "The MARK was stated by a person, not checked",
      );
    } else if (!cancel) {
      fail(CANCEL_UNSUPPORTED_CODE, "The integration cannot cancel");
    } else if (!copy.credentials) {
      fail(NO_CREDENTIALS_CODE, "No active credentials");
    } else if (copy.cancelling) {
      fail(
        CANCEL_IN_PROGRESS_CODE,
        "A cancel of this invoice is already running",
      );
    } else {
      const taken = await run((db) => claim(db, orgId, documentId, copy.id));
      if ("code" in taken) {
        fail(taken.code, "The cancel was not started");
        continue;
      }
      const out = await callCancel(run, cancel, copy, orgId, taken.token);
      if (out.superseded) {
        fail(CANCEL_IN_PROGRESS_CODE, "The copy changed while the cancel ran");
      } else if (out.ok) {
        results.push({
          kind: integration.kind,
          ok: true,
          submissionId: copy.id,
        });
      } else fail(CANCEL_FAILED_CODE, out.error);
    }
  }
  return results;
}

/** The call, with no scope open, and its stored outcome: cancelled, or confirmed again. */
async function callCancel(
  run: Run,
  cancel: NonNullable<
    ReturnType<typeof getCountryProvider>["integrations"][number]["cancel"]
  >,
  copy: Copy,
  orgId: string,
  token: Date,
): Promise<{ ok: boolean; error?: string; superseded?: boolean }> {
  const done = log.time("cancel");
  let result: { ok: boolean; errorMessage?: string; responsePayload?: unknown };
  try {
    assertOutsideTenantScope("The cancel");
    result = await cancel({
      externalId: copy.externalId,
      orgId,
      credentials: copy.credentials!.configJson,
    });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Cancel threw";
    done("cancel threw", { orgId, errorMessage });
    result = { ok: false, errorMessage };
  }
  done("cancel finished", { orgId, ok: result.ok });
  // Only the claim this call made may end it: a copy somebody else took over
  // or cancelled meanwhile keeps its newer state.
  const written = await run((db) =>
    db
      .update(submissions)
      .set(
        result.ok
          ? {
              status: STATUS.CANCELLED,
              responseJson: result.responsePayload ?? null,
              updatedAt: new Date(),
            }
          : { status: STATUS.CONFIRMED, updatedAt: new Date() },
      )
      .where(
        and(
          eq(submissions.id, copy.id),
          eq(submissions.orgId, orgId),
          eq(submissions.status, STATUS.CANCELLING),
          eq(submissions.updatedAt, token),
        ),
      )
      .returning({ id: submissions.id }),
  );
  if (written.length === 0) return { ok: false, superseded: true };
  return { ok: result.ok, error: result.errorMessage };
}
