import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { Integration } from "@opentab/country-kit";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  inboundDocuments,
  organisations,
} from "@opentab/db/schema";
import type { CountryProvider } from "@opentab/country-kit";
import { SEND_ABSENT_CONFIRMED_CODE } from "@/lib/config";
import { assertOutsideTenantScope, type inOrg } from "@/lib/tenancy";
import { loadCredentials } from "./load-credentials";
import { cannotClear, findSentAs, type SentIssuer } from "./retry-check";
import { currentCopies, sendOutcome } from "./send-outcome";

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
  | "not_at_authority"
  | "nothing_to_cancel"
  | "mark_unverified"
  | "unknown_integration"
  | "no_credentials"
  | "no_lookup_input";

export class SubmissionRefusedError extends Error {
  constructor(readonly reason: ResolutionReason) {
    super(`Refused: ${reason}`);
    this.name = "SubmissionRefusedError";
  }
}

/** What the lookup said, taken before the lock. `none`: the integration has no lookup for this kind of document (anything else that stops a lookup is refused). */
type Lookup =
  | { state: "found"; externalId: string; qrUrl: string | null }
  | { state: "not_found" }
  | { state: "none" }
  | { state: "unknown"; stuck: boolean };

/** The newest attempt as the lookup judged it: the write must still find exactly this. */
interface Seen {
  id: string;
  status: number;
  updatedAt: Date;
  stale: boolean;
}

export interface Prepared {
  seen: Seen | null;
  lookup: Lookup;
  externalIdPattern: RegExp | null;
}

type Args = { orgId: string; documentId: string; integration: string };

/**
 * The attempt that says what the authority holds (`currentCopies`): a
 * confirmed one, else the newest real one; a preflight refusal is no attempt.
 * `lock` takes the rows.
 */
async function newestAttempt(db: Db, a: Args, lock = false) {
  const query = db
    .select({
      id: submissions.id,
      kind: submissions.kind,
      status: submissions.status,
      errorCode: submissions.errorCode,
      attemptCount: submissions.attemptCount,
      hasResponse: sql<boolean>`${submissions.responseJson} is not null`,
      stale: sql<boolean>`${submissions.updatedAt} < now() - interval '15 minutes'`,
      updatedAt: submissions.updatedAt,
      requestJson: submissions.requestJson,
    })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, a.orgId),
        eq(submissions.documentId, a.documentId),
        eq(submissions.kind, a.integration),
      ),
    )
    .orderBy(desc(submissions.createdAt));
  return currentCopies(await (lock ? query.for("update") : query))[0];
}

/**
 * Before the lock and outside any tenant scope: reads the newest attempt and,
 * where the integration can look the invoice up, asks the authority. A credit
 * note has no lookup, so a person's word is all there is.
 */
export async function prepareResolution(
  a: Args,
  deps: {
    inOrg: typeof inOrg;
    /** `getCountryProvider`, passed in: this file cannot import its own index. */
    providerOf: (countryCode: string | null) => CountryProvider;
  },
): Promise<Prepared> {
  const run = <T>(fn: (db: Db) => Promise<T>) =>
    deps.inOrg({ orgId: a.orgId, userId: null }, fn);
  const none: Prepared = {
    seen: null,
    lookup: { state: "none" },
    externalIdPattern: null,
  };
  // Loaded here, not at the top: submit-document imports the index, which exports this file.
  const { lookupInput } = await import("./submit-document");
  const read = await run(async (db) => {
    const [org] = await db
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, a.orgId));
    const [doc] = await db
      .select({
        kind: documents.kind,
        issuer: documents.issuer,
        origin: documents.origin,
      })
      .from(documents)
      .where(and(eq(documents.id, a.documentId), eq(documents.orgId, a.orgId)));
    const attempt = doc ? await newestAttempt(db, a) : undefined;
    const provider = deps.providerOf(org?.countryCode ?? null);
    const integration = provider.integrations.find(
      (i) => i.kind === a.integration,
    );
    const credentials = integration
      ? await loadCredentials(db, a.orgId, provider.code, a.integration)
      : undefined;
    // The authority is asked only about a send that is unclear now.
    const asks =
      doc?.kind === "invoice" &&
      doc.issuer === "opentab" &&
      doc.origin !== "import" &&
      !!attempt &&
      attempt.status !== STATUS.CANCELLING &&
      !(attempt.status === STATUS.PENDING && !attempt.stale) &&
      sendOutcome(attempt) === "unclear";
    // No lookup for this kind: the person's word. Any other gap is a refusal.
    if (asks && !integration) {
      throw new SubmissionRefusedError("unknown_integration");
    }
    if (!asks || !integration?.findSent)
      return { attempt, integration, input: null };
    if (!credentials) throw new SubmissionRefusedError("no_credentials");
    const input = await lookupInput(
      db,
      a.orgId,
      a.documentId,
      credentials.configJson,
    );
    if (!input) throw new SubmissionRefusedError("no_lookup_input");
    return { attempt, integration, input };
  });
  const { attempt, integration, input } = read;
  if (!attempt) return none;
  const seen = {
    id: attempt.id,
    status: attempt.status,
    updatedAt: attempt.updatedAt,
    stale: attempt.stale,
  };
  const externalIdPattern = integration?.externalIdPattern ?? null;
  if (!input || !integration?.findSent) {
    return { seen, lookup: { state: "none" }, externalIdPattern };
  }
  assertOutsideTenantScope("The lookup");
  const sent = (attempt.requestJson as { sentIssuer?: SentIssuer } | null)
    ?.sentIssuer;
  let threw = false;
  const found = await findSentAs(integration, input, sent).catch(() => {
    threw = true;
    return null;
  });
  return {
    seen,
    externalIdPattern,
    lookup: lookupOf(found, threw, integration, input, sent),
  };
}

function lookupOf(
  found: Awaited<ReturnType<typeof findSentAs>> | null,
  threw: boolean,
  integration: Integration,
  input: Parameters<typeof cannotClear>[1],
  sent: SentIssuer | undefined,
): Lookup {
  if (found?.state === "found") {
    return {
      state: "found",
      externalId: found.externalId,
      qrUrl: found.qrUrl ?? null,
    };
  }
  if (found?.state === "not_found") return { state: "not_found" };
  // A lookup that threw may work later; only a settled doubt lets a person decide.
  const stuck =
    found?.state === "unknown" && found.stuck === true
      ? true
      : !threw && cannotClear(integration, input, sent);
  return { state: "unknown", stuck };
}

export interface Resolution {
  /** What was stored: the person's answer, or the authority's when the lookup found the document. */
  stored: "absent" | "present";
  /** True when the authority said so (a lookup found it); false: a person's word (stated). */
  confirmed: boolean;
  externalId: string | null;
  documentVoid: boolean;
}

type ApplyArgs = Args & {
  kind: "invoice" | "credit_note";
  answer: "absent" | "present";
  externalId?: string | null;
  userId: string | null;
  now: Date;
};

/** The document and the attempt, locked and checked: only an unclear send, unchanged since the lookup, may be answered. */
async function lockUnclear(tx: Db, a: ApplyArgs, prepared: Prepared) {
  const [doc] = await tx
    .select({
      kind: documents.kind,
      status: documents.status,
      issuer: documents.issuer,
      origin: documents.origin,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(and(eq(documents.id, a.documentId), eq(documents.orgId, a.orgId)))
    .for("update");
  if (!doc || doc.deletedAt || doc.kind !== a.kind) {
    throw new SubmissionRefusedError("not_found");
  }
  if (doc.issuer !== "opentab" || doc.origin === "import") {
    throw new SubmissionRefusedError("external_document");
  }
  const row = await newestAttempt(tx, a, true);
  const { seen } = prepared;
  if (!row || !seen) throw new SubmissionRefusedError("not_unclear");
  if (
    row.id !== seen.id ||
    row.status !== seen.status ||
    row.stale !== seen.stale ||
    row.updatedAt.getTime() !== seen.updatedAt.getTime()
  ) {
    throw new SubmissionRefusedError("changed_elsewhere");
  }
  if (row.status === STATUS.CANCELLING) {
    throw new SubmissionRefusedError("cancel_running");
  }
  if (row.status === STATUS.PENDING && !row.stale) {
    throw new SubmissionRefusedError("send_running");
  }
  if (sendOutcome(row) !== "unclear") {
    throw new SubmissionRefusedError("not_unclear");
  }
  return { doc, row, seen };
}

/** Writes the answer where id, old status and old `updated_at` still match. */
async function storeAnswer(
  tx: Db,
  a: ApplyArgs,
  locked: Awaited<ReturnType<typeof lockUnclear>>,
  set: Partial<typeof submissions.$inferInsert>,
) {
  const { row, seen } = locked;
  const done = await tx
    .update(submissions)
    .set({
      ...set,
      attemptCount: 1,
      updatedAt: a.now,
      requestJson: {
        ...((row.requestJson as Record<string, unknown> | null) ?? {}),
        resolution: {
          by: a.userId,
          at: a.now.toISOString(),
          answer: a.answer,
        },
      },
    })
    .where(
      and(
        eq(submissions.id, row.id),
        eq(submissions.orgId, a.orgId),
        eq(submissions.status, seen.status),
        eq(submissions.updatedAt, seen.updatedAt),
      ),
    )
    .returning({ id: submissions.id });
  if (done.length === 0) throw new SubmissionRefusedError("changed_elsewhere");
}

/** The MARK a person states, when it fits the authority's shape and the lookup (if any) agrees. */
function checkedMark(a: ApplyArgs, prepared: Prepared): string {
  const mark = a.externalId?.trim();
  const { lookup, externalIdPattern } = prepared;
  if (
    !mark ||
    mark.length > 100 ||
    (externalIdPattern && !externalIdPattern.test(mark))
  ) {
    throw new SubmissionRefusedError("mark_invalid");
  }
  if (lookup.state === "not_found") {
    throw new SubmissionRefusedError("not_at_authority");
  }
  if (lookup.state === "found" && lookup.externalId !== mark) {
    throw new SubmissionRefusedError("mark_mismatch");
  }
  return mark;
}

/**
 * Inside the caller's transaction: locks the document and the attempt that
 * says what the authority holds, judges the answer, and writes it. A lookup
 * that found the document wins over "it is not there"; a MARK is stored as
 * confirmed only when the lookup says so, and without a lookup it stays marked
 * as stated by a person.
 */
export async function applyResolution(
  tx: Db,
  a: ApplyArgs,
  prepared: Prepared,
): Promise<Resolution> {
  const locked = await lockUnclear(tx, a, prepared);
  const { lookup } = prepared;
  const done = (
    stored: Resolution["stored"],
    confirmed: boolean,
    externalId: string | null,
  ): Resolution => ({
    stored,
    confirmed,
    externalId,
    documentVoid: locked.doc.status === "void",
  });
  const confirm = async (
    externalId: string,
    qrUrl: string | null,
    confirmed: boolean,
  ) => {
    await storeAnswer(tx, a, locked, {
      status: confirmed ? STATUS.CONFIRMED : STATUS.STATED,
      externalId,
      qrUrl,
      errorCode: null,
      errorMessage: null,
      submittedAt: a.now,
    });
    return done("present", confirmed, externalId);
  };
  // A stated MARK changes only on the authority's word: a lookup that found the document or complete "not found".
  if (
    locked.row.status === STATUS.STATED &&
    lookup.state !== "found" &&
    lookup.state !== "not_found"
  ) {
    throw new SubmissionRefusedError("mark_unverified");
  }

  // The authority's own answer wins over a person's.
  if (lookup.state === "found" && a.answer === "absent") {
    return confirm(lookup.externalId, lookup.qrUrl, true);
  }
  if (lookup.state === "unknown" && !lookup.stuck) {
    throw new SubmissionRefusedError("lookup_failed");
  }
  if (a.answer === "absent") {
    await storeAnswer(tx, a, locked, {
      status: STATUS.FAILED,
      errorCode: SEND_ABSENT_CONFIRMED_CODE,
      errorMessage: null,
    });
    return done("absent", lookup.state === "not_found", null);
  }
  const mark = checkedMark(a, prepared);
  if (await markHeldElsewhere(tx, a, mark, locked.row.id)) {
    throw new SubmissionRefusedError("mark_taken");
  }
  return lookup.state === "found"
    ? confirm(mark, lookup.qrUrl, true)
    : confirm(mark, null, false);
}

/** True when another attempt or a source record of the organisation already holds this MARK. */
async function markHeldElsewhere(
  tx: Db,
  a: Args,
  mark: string,
  attemptId: string,
): Promise<boolean> {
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
  if (other) return true;
  const [source] = await tx
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, a.orgId),
        eq(inboundDocuments.externalRef, mark),
        or(
          isNull(inboundDocuments.documentId),
          ne(inboundDocuments.documentId, a.documentId),
        ),
      ),
    )
    .limit(1);
  return !!source;
}

/**
 * A void invoice whose copy at the authority may still be valid: the newest
 * real attempt of some integration is confirmed or being cancelled, or is
 * unclear (a copy only stated by a person is refused). Returns the
 * integrations to cancel, or throws why there is nothing to cancel.
 */
export async function copiesToCancel(
  tx: Db,
  a: { orgId: string; documentId: string },
): Promise<string[]> {
  const [doc] = await tx
    .select({
      kind: documents.kind,
      status: documents.status,
      issuer: documents.issuer,
      origin: documents.origin,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(and(eq(documents.id, a.documentId), eq(documents.orgId, a.orgId)))
    .for("update");
  if (!doc || doc.deletedAt) throw new SubmissionRefusedError("not_found");
  if (doc.issuer !== "opentab" || doc.origin === "import") {
    throw new SubmissionRefusedError("external_document");
  }
  if (doc.kind !== "invoice" || doc.status !== "void") {
    throw new SubmissionRefusedError("nothing_to_cancel");
  }
  const rows = await tx
    .select({
      kind: submissions.kind,
      status: submissions.status,
      errorCode: submissions.errorCode,
      attemptCount: submissions.attemptCount,
      hasResponse: sql<boolean>`${submissions.responseJson} is not null`,
    })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, a.orgId),
        eq(submissions.documentId, a.documentId),
      ),
    )
    .orderBy(desc(submissions.createdAt));
  const open = currentCopies(rows).filter(
    (r) =>
      r.status !== STATUS.CANCELLED &&
      (r.status === STATUS.CONFIRMED ||
        r.status === STATUS.CANCELLING ||
        sendOutcome(r) === "unclear"),
  );
  if (open.length === 0) throw new SubmissionRefusedError("nothing_to_cancel");
  if (open.some((r) => r.status === STATUS.STATED)) {
    throw new SubmissionRefusedError("mark_unverified");
  }
  return open.map((r) => r.kind);
}
