import { and, desc, eq, inArray, sql } from "drizzle-orm";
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
  DOCUMENT_KIND_NOT_SUPPORTED_CODE,
  DOCUMENT_NOT_FOUND_CODE,
  NO_CREDENTIALS_CODE,
  SEND_IN_PROGRESS_CODE,
  isDirectSubmissionEnabled,
} from "@/lib/config";
import { createLogger } from "@/lib/logging";
import { assertOutsideTenantScope, type inOrg } from "@/lib/tenancy";
import { refuseExternalCancel } from "./external-invoice-refusal";
import { loadCredentials } from "./load-credentials";
import type { Run } from "./retry-check";
import type { SubmitInvoiceResult } from "./submit-invoice";

const log = createLogger("country-cancel-document");

/** A cancel with no answer for 15 minutes counts as unclear and may be claimed again. */
const staleSql = sql`${submissions.updatedAt} < now() - interval '15 minutes'`;

/** A send of this document that has not answered for under 15 minutes. */
function sendRunning(db: Db, orgId: string, documentId: string) {
  return db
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
}

interface Copy {
  id: string;
  externalId: string;
  /** A cancel of this copy runs or was lost, and is not yet stale. */
  cancelling: boolean;
}

interface Loaded {
  provider: ReturnType<typeof getCountryProvider>;
  doc: { kind: string; status: string } | null;
  refusal: SubmitInvoiceResult[] | null;
  sending: boolean;
  copies: Map<string, Copy>;
  /** The active credentials of each integration that holds a copy. */
  credentials: Map<string, unknown>;
}

/** Everything the cancel reads, in one scope; the integration call needs no more. */
async function load(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<Loaded | null> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) return null;
  const provider = getCountryProvider(org.countryCode);
  const [doc = null] = await db
    .select({ kind: documents.kind, status: documents.status })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.orgId, orgId)));
  const loaded: Loaded = {
    provider,
    doc,
    refusal: doc ? await refuseExternalCancel(db, { documentId }, orgId) : null,
    sending: false,
    copies: new Map(),
    credentials: new Map(),
  };
  if (!doc || loaded.refusal) return loaded;
  loaded.sending = (await sendRunning(db, orgId, documentId)).length > 0;
  const rows = await db
    .select({
      id: submissions.id,
      kind: submissions.kind,
      status: submissions.status,
      externalId: submissions.externalId,
      stale: sql<boolean>`${staleSql}`,
    })
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, orgId),
        eq(submissions.documentId, documentId),
        inArray(submissions.status, [STATUS.CONFIRMED, STATUS.CANCELLING]),
      ),
    )
    .orderBy(desc(submissions.createdAt));
  for (const row of rows) {
    if (!row.externalId || loaded.copies.has(row.kind)) continue;
    loaded.copies.set(row.kind, {
      id: row.id,
      externalId: row.externalId,
      cancelling: row.status === STATUS.CANCELLING && !row.stale,
    });
  }
  for (const kind of loaded.copies.keys()) {
    const cred = await loadCredentials(db, orgId, provider.code, kind);
    if (cred) loaded.credentials.set(kind, cred.configJson);
  }
  return loaded;
}

type Claim = "claimed" | "sending" | "cancelling" | "not_void";

/**
 * Takes the copy for one cancel: under the document's row lock (a send opens
 * its attempt under the same lock) the document must still be void with no
 * send running, and one update moves the copy from confirmed to cancelling.
 * A second cancel at the same time finds it taken.
 */
async function claim(
  db: Db,
  orgId: string,
  documentId: string,
  copyId: string,
): Promise<Claim> {
  const [doc] = await db
    .select({ status: documents.status })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.orgId, orgId)))
    .for("update");
  if (doc?.status !== "void") return "not_void";
  if ((await sendRunning(db, orgId, documentId)).length > 0) return "sending";
  const taken = await db
    .update(submissions)
    .set({ status: STATUS.CANCELLING, updatedAt: new Date() })
    .where(
      and(
        eq(submissions.id, copyId),
        eq(submissions.orgId, orgId),
        sql`(${submissions.status} = ${STATUS.CONFIRMED} or (${submissions.status} = ${STATUS.CANCELLING} and ${staleSql}))`,
      ),
    )
    .returning({ id: submissions.id });
  return taken.length > 0 ? "claimed" : "cancelling";
}

const refused = (
  kind: string,
  errorCode: string,
  error: string,
): SubmitInvoiceResult[] => [{ kind, ok: false, errorCode, error }];

/**
 * Cancels an issued, now void invoice at every integration that holds a
 * confirmed copy. Reads and writes run in short `inOrg` scopes; the integration
 * call runs with no scope open, so no transaction waits on the authority. One
 * cancel per copy at a time, and none while a send runs. Invoices only: a credit
 * note is never cancelled at the tax system.
 */
export async function cancelDocument(
  args: { orgId: string; documentId: string; userId: string | null },
  deps: { inOrg: typeof inOrg },
): Promise<SubmitInvoiceResult[]> {
  const { orgId, documentId, userId } = args;
  const run: Run = (fn) => deps.inOrg({ orgId, userId }, fn);
  const loaded = await run((db) => load(db, orgId, documentId));
  const { provider, doc } = loaded ?? {};
  if (!loaded || !doc) {
    return refused("unknown", DOCUMENT_NOT_FOUND_CODE, "Not found");
  }
  if (doc.kind !== "invoice") {
    return refused(
      "unknown",
      DOCUMENT_KIND_NOT_SUPPORTED_CODE,
      "Only an invoice is cancelled",
    );
  }
  if (loaded.refusal) return loaded.refusal;
  if (provider!.integrations.length === 0) return [];
  if (!isDirectSubmissionEnabled()) {
    return refused(
      "unknown",
      DIRECT_SUBMISSION_DISABLED_CODE,
      "Direct submission is turned off",
    );
  }
  if (doc.status !== "void") {
    return refused(
      "unknown",
      CANCEL_NOT_VOID_CODE,
      "Only a void invoice is cancelled",
    );
  }
  if (loaded.sending) {
    return refused("unknown", SEND_IN_PROGRESS_CODE, "A send is still running");
  }

  const results: SubmitInvoiceResult[] = [];
  for (const integration of provider!.integrations) {
    const kind = integration.kind;
    const copy = loaded.copies.get(kind);
    if (!copy) continue;
    const base = { kind, ok: false, submissionId: copy.id };
    if (!integration.cancel) {
      results.push({
        ...base,
        errorCode: CANCEL_UNSUPPORTED_CODE,
        error: "The integration cannot cancel",
      });
      continue;
    }
    if (!loaded.credentials.has(kind)) {
      results.push({
        ...base,
        errorCode: NO_CREDENTIALS_CODE,
        error: "No active credentials",
      });
      continue;
    }
    if (copy.cancelling) {
      results.push({
        ...base,
        errorCode: CANCEL_IN_PROGRESS_CODE,
        error: "A cancel of this document is already running",
      });
      continue;
    }
    results.push(
      await cancelCopy(run, integration, copy, loaded.credentials.get(kind), {
        ...args,
        countryCode: provider!.code,
      }),
    );
  }
  return results;
}

/** One copy: claim it, call the integration with no scope open, store the answer. */
async function cancelCopy(
  run: Run,
  integration: NonNullable<
    ReturnType<typeof getCountryProvider>["integrations"][number]
  >,
  copy: Copy,
  credentials: unknown,
  args: { orgId: string; documentId: string; countryCode: string },
): Promise<SubmitInvoiceResult> {
  const { orgId, documentId, countryCode } = args;
  const kind = integration.kind;
  const base = { kind, ok: false, submissionId: copy.id };
  const taken = await run((db) => claim(db, orgId, documentId, copy.id));
  if (taken !== "claimed") {
    const code =
      taken === "sending"
        ? SEND_IN_PROGRESS_CODE
        : taken === "not_void"
          ? CANCEL_NOT_VOID_CODE
          : CANCEL_IN_PROGRESS_CODE;
    return { ...base, errorCode: code, error: "The cancel was not started" };
  }
  const ctx = {
    documentId,
    orgId,
    countryCode,
    kind,
    externalId: copy.externalId,
  };
  const done = log.time("cancel");
  let result;
  try {
    assertOutsideTenantScope("The cancel");
    result = await integration.cancel!({
      externalId: copy.externalId,
      orgId,
      credentials,
    });
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Cancel threw";
    done("cancel threw", { ...ctx, errorMessage });
    await release(run, orgId, copy.id);
    return { ...base, error: errorMessage, errorCode: CANCEL_FAILED_CODE };
  }
  done("cancel finished", { ...ctx, ok: result.ok });
  if (!result.ok) {
    await release(run, orgId, copy.id);
    return {
      ...base,
      error: result.errorMessage,
      errorCode: CANCEL_FAILED_CODE,
    };
  }
  await run((db) =>
    db
      .update(submissions)
      .set({
        status: STATUS.CANCELLED,
        responseJson: result.responsePayload ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(submissions.id, copy.id), eq(submissions.orgId, orgId))),
  );
  return { ...base, ok: true };
}

/** A cancel the authority did not accept: the copy is confirmed again. */
function release(run: Run, orgId: string, copyId: string) {
  return run((db) =>
    db
      .update(submissions)
      .set({ status: STATUS.CONFIRMED, updatedAt: new Date() })
      .where(
        and(
          eq(submissions.id, copyId),
          eq(submissions.orgId, orgId),
          eq(submissions.status, STATUS.CANCELLING),
        ),
      ),
  );
}
