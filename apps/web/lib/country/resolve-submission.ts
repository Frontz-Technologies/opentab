import { and, desc, eq, sql } from "drizzle-orm";
import { lockExistingDocuments } from "@/lib/books";
import type { Integration } from "@opentab/country-kit";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  organisations,
} from "@opentab/db/schema";
import { SEND_ABSENT_CONFIRMED_CODE } from "@/lib/config";
import { assertOutsideTenantScope, type inOrg } from "@/lib/tenancy";
import { loadCredentials } from "./load-credentials";
import {
  assertMarkFree,
  SubmissionRefusedError,
  UNCLEAR_AFTER_MINUTES,
} from "./mark";
import { getCountryProvider } from "./provider";
import { cannotClear, findSentAs, type SentIssuer } from "./retry-check";
import { currentCopies, sendOutcome } from "./send-outcome";
import { lookupInput } from "./submit-document";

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

/** The attempt that says what the authority holds (`currentCopies`); `lock` takes the rows. */
async function newestAttempt(db: Db, a: Args, lock = false) {
  const query = db
    .select({
      id: submissions.id,
      kind: submissions.kind,
      status: submissions.status,
      attemptCount: submissions.attemptCount,
      unclear: submissions.unclear,
      stale: sql<boolean>`${submissions.updatedAt} < now() - make_interval(mins => ${UNCLEAR_AFTER_MINUTES})`,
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

/** Before the lock, outside any tenant scope: reads the attempt and, where the integration has a lookup, asks the authority. */
export async function prepareResolution(
  a: Args,
  deps: {
    inOrg: typeof inOrg;
  },
): Promise<Prepared> {
  const run = <T>(fn: (db: Db) => Promise<T>) =>
    deps.inOrg({ orgId: a.orgId, userId: null }, fn);
  const read = await run(async (db) => {
    const [org] = await db
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, a.orgId));
    const [doc] = await db
      .select({
        kind: documents.kind,
        issuer: documents.issuer,
      })
      .from(documents)
      .where(and(eq(documents.id, a.documentId), eq(documents.orgId, a.orgId)));
    const attempt = doc ? await newestAttempt(db, a) : undefined;
    if (!org) throw new Error("Organisation not found");
    const provider = getCountryProvider(org.countryCode);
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
  if (!attempt) {
    return { seen: null, lookup: { state: "none" }, externalIdPattern: null };
  }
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
  /** The person's answer, or the authority's when a lookup found the document. */
  stored: "absent" | "present";
  /** True when a lookup found it; false: a person's word (stated). */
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

/** Locks a document of ours; a deleted one is not found, an externally issued one is not ours to settle. */
async function lockOwnDocument(tx: Db, a: Pick<Args, "orgId" | "documentId">) {
  const [doc] = await lockExistingDocuments(tx, a.orgId, [a.documentId]);
  if (!doc || doc.deletedAt) throw new SubmissionRefusedError("not_found");
  if (doc.issuer !== "opentab") {
    throw new SubmissionRefusedError("external_document");
  }
  return doc;
}

/** The document and the attempt, locked and checked: only an unclear send, unchanged since the lookup, may be answered. */
async function lockUnclear(tx: Db, a: ApplyArgs, prepared: Prepared) {
  const doc = await lockOwnDocument(tx, a);
  if (doc.kind !== a.kind) throw new SubmissionRefusedError("not_found");
  const row = await newestAttempt(tx, a, true);
  const { seen } = prepared;
  if (!row || !seen) throw new SubmissionRefusedError("not_unclear");
  if (
    row.id !== seen.id ||
    row.status !== seen.status ||
    row.stale !== seen.stale
  ) {
    throw new SubmissionRefusedError("changed_elsewhere");
  }
  const why =
    row.status === STATUS.CANCELLING
      ? "cancel_running"
      : row.status === STATUS.PENDING && !row.stale
        ? "send_running"
        : sendOutcome(row) !== "unclear" && "not_unclear";
  if (why) throw new SubmissionRefusedError(why);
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
 * Inside the caller's transaction: locks the document and the attempt, judges
 * the answer and writes it. A lookup that found the document wins over "it is
 * not there"; a MARK is confirmed only by a lookup, else it stays stated.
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
  // A stated MARK is taken back only on the authority's word (a lookup that found the document, or a complete "not found"); another MARK may be stated where no lookup can answer.
  if (
    locked.row.status === STATUS.STATED &&
    a.answer === "absent" &&
    lookup.state !== "found" &&
    lookup.state !== "not_found"
  ) {
    throw new SubmissionRefusedError("mark_unverified");
  }

  // The authority's own answer wins over a person's.
  if (lookup.state === "found" && a.answer === "absent") {
    await assertMarkFree(tx, a, lookup.externalId, locked.row.id);
    return confirm(lookup.externalId, lookup.qrUrl, true);
  }
  if (lookup.state === "unknown" && !lookup.stuck) {
    throw new SubmissionRefusedError("lookup_failed");
  }
  if (a.answer === "absent") {
    if (!locked.row.stale) throw new SubmissionRefusedError("too_soon");
    // A withdrawn MARK goes with its QR address: nothing may match it later.
    await storeAnswer(tx, a, locked, {
      status: STATUS.FAILED,
      errorCode: SEND_ABSENT_CONFIRMED_CODE,
      errorMessage: null,
      externalId: null,
      qrUrl: null,
    });
    return done("absent", lookup.state === "not_found", null);
  }
  const mark = checkedMark(a, prepared);
  await assertMarkFree(tx, a, mark, locked.row.id);
  return lookup.state === "found"
    ? confirm(mark, lookup.qrUrl, true)
    : confirm(mark, null, false);
}

/** Locks a void invoice of ours before a new cancel; any other document has nothing to cancel. */
export async function lockVoidInvoice(
  tx: Db,
  a: Pick<Args, "orgId" | "documentId">,
): Promise<void> {
  const doc = await lockOwnDocument(tx, a);
  if (doc.kind !== "invoice" || doc.status !== "void") {
    throw new SubmissionRefusedError("nothing_to_cancel");
  }
}
