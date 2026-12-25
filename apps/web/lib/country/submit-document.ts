import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import type {
  Document,
  DocumentLine,
  DocumentLineTax,
} from "@opentab/db/schema";
import {
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentLineTaxes,
  documentLines,
  documentLinks,
  documents,
  organisations,
} from "@opentab/db/schema";
import type {
  Integration,
  IntegrationCreditNoteInput,
  IntegrationInvoiceInput,
  IntegrationSubmitResult,
} from "@opentab/country-kit";
import { getCountryProvider } from "@/lib/country";
import {
  DIRECT_SUBMISSION_DISABLED_CODE,
  DOCUMENT_KIND_NOT_SUPPORTED_CODE,
  SEND_IN_PROGRESS_CODE,
  PARENT_NOT_CONFIRMED_CODE,
  VOIDED_DURING_SEND_CODE,
  SEVERAL_PARENTS_NOT_SUPPORTED_CODE,
  TAXES_NOT_SUPPORTED_CODE,
  isDirectSubmissionEnabled,
} from "@/lib/config";
import { recordActivityInTx } from "@/lib/activities/record";
import { ACTIVITY_TYPE, type ActivityType } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { assertOutsideTenantScope, type inOrg } from "@/lib/tenancy";
import {
  asInvoiceInput,
  toCreditNoteInput,
  toInvoiceInput,
} from "./document-input";
import { loadCredentials } from "./load-credentials";
import { persistPreflightFailure } from "./preflight-failure";
import {
  NO_ERROR,
  notSendableResult,
  openAttempt,
  refuseIfConfirmed,
  type Run,
} from "./retry-check";
import { targetEntity } from "./submission-target";
import type { SubmitInvoiceResult } from "./submit-invoice";

const log = createLogger("country-submit-document");

type PerKind = {
  credId?: string;
  credentials?: unknown;
  hasCredentials: boolean;
  /** The authority's id of the credited invoice, from its confirmed attempt. */
  parentMark: string | null;
};

interface Loaded {
  org: { taxId: string | null; countryCode: string | null };
  provider: ReturnType<typeof getCountryProvider>;
  doc: Document | null;
  lines: DocumentLine[];
  taxes: DocumentLineTax[];
  links: number;
  parent: { id: string; number: string | null } | null;
  perKind: Map<string, PerKind>;
}

/** Everything the send reads, in one scope; the integration call needs no more. */
async function load(
  db: Db,
  orgId: string,
  documentId: string,
): Promise<Loaded | null> {
  const [org] = await db
    .select({
      taxId: organisations.taxId,
      countryCode: organisations.countryCode,
    })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) return null;
  const provider = getCountryProvider(org.countryCode);
  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
  const none = {
    lines: [],
    taxes: [],
    links: 0,
    parent: null,
    perKind: new Map(),
  };
  if (!doc) return { org, provider, doc: null, ...none };
  const lines = await db
    .select()
    .from(documentLines)
    .where(eq(documentLines.documentId, documentId))
    .orderBy(asc(documentLines.position));
  const taxes = await db
    .select()
    .from(documentLineTaxes)
    .where(eq(documentLineTaxes.documentId, documentId));
  const links = await db
    .select({ toId: documentLinks.toDocumentId })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, documentId),
        eq(documentLinks.type, "credits"),
      ),
    );
  const [parent = null] =
    links.length === 1
      ? await db
          .select({ id: documents.id, number: documents.number })
          .from(documents)
          .where(
            and(eq(documents.orgId, orgId), eq(documents.id, links[0].toId)),
          )
      : [];
  const perKind = new Map<string, PerKind>();
  for (const integration of provider.integrations) {
    const cred =
      integration.requiresCredentials === false
        ? undefined
        : await loadCredentials(db, orgId, provider.code, integration.kind);
    const [mark] = parent
      ? await db
          .select({ externalId: submissions.externalId })
          .from(submissions)
          .where(
            and(
              eq(submissions.orgId, orgId),
              eq(submissions.documentId, parent.id),
              eq(submissions.kind, integration.kind),
              eq(submissions.status, STATUS.CONFIRMED),
            ),
          )
          .orderBy(desc(submissions.submittedAt))
          .limit(1)
      : [];
    perKind.set(integration.kind, {
      credId: cred?.id,
      credentials: cred?.configJson,
      hasCredentials: integration.requiresCredentials === false || !!cred,
      parentMark: mark?.externalId ?? null,
    });
  }
  return {
    org,
    provider,
    doc,
    lines,
    taxes,
    links: links.length,
    parent,
    perKind,
  };
}

/** Why a document can never be sent to an integration, before any call. */
function refusalOf({ doc, taxes, links }: Loaded & { doc: Document }) {
  if (doc.kind !== "invoice" && doc.kind !== "credit_note") {
    return {
      code: DOCUMENT_KIND_NOT_SUPPORTED_CODE,
      message: "This kind of document is not sent to an integration",
    };
  }
  if (taxes.some((t) => t.taxType !== "vat")) {
    return {
      code: TAXES_NOT_SUPPORTED_CODE,
      message: "Withholding, stamp duty, fees and other taxes are not sent",
    };
  }
  if (doc.kind === "credit_note" && links > 1) {
    return {
      code: SEVERAL_PARENTS_NOT_SUPPORTED_CODE,
      message: "A credit note against several invoices is not sent",
    };
  }
  return null;
}

type Note = (
  db: Db,
  type: ActivityType,
  payload: Record<string, unknown>,
) => Promise<void>;

interface Job {
  run: Run;
  orgId: string;
  userId: string | null;
  loaded: Loaded;
  doc: Document;
  refusal: ReturnType<typeof refusalOf>;
}

/**
 * Sends one issued document to every integration of the organisation's country,
 * at most once. Reads and writes run in short `inOrg` scopes; the integration
 * call runs with no scope open.
 */
export async function submitDocument(
  args: { orgId: string; documentId: string; userId: string | null },
  deps: { inOrg: typeof inOrg },
): Promise<SubmitInvoiceResult[]> {
  const { orgId, documentId, userId } = args;
  const run: Run = (fn) => deps.inOrg({ orgId, userId }, fn);
  const loaded = await run((db) => load(db, orgId, documentId));
  const notFound = [{ kind: "unknown", ok: false, error: "Not found" }];
  if (!loaded) return notFound;
  const { provider, doc } = loaded;
  if (provider.integrations.length === 0) return [];
  if (!isDirectSubmissionEnabled()) {
    return [
      {
        kind: "unknown",
        ok: false,
        errorCode: DIRECT_SUBMISSION_DISABLED_CODE,
        error: "Direct submission is turned off",
      },
    ];
  }
  if (!doc) return notFound;
  if (
    doc.status !== "issued" ||
    doc.issuer !== "opentab" ||
    doc.deletedAt !== null
  ) {
    return [notSendableResult("unknown")];
  }
  const job = {
    run,
    orgId,
    userId,
    loaded,
    doc,
    refusal: refusalOf({ ...loaded, doc }),
  };
  const results: SubmitInvoiceResult[] = [];
  for (const integration of provider.integrations) {
    // As on the old path: an integration that cannot send this kind is skipped.
    const sends =
      doc.kind === "invoice"
        ? integration.submit
        : integration.submitCreditNote;
    if (!sends) continue;
    results.push(await sendTo(job, integration));
  }
  return results;
}

/** Writes an activity entry on the document; only myDATA has activity types. */
function noteWriter(w: {
  orgId: string;
  userId: string | null;
  kind: string;
  documentId: string;
  submissionId: string;
}): Note {
  return (db, type, payload) =>
    w.kind !== "mydata"
      ? Promise.resolve()
      : recordActivityInTx(db, {
          orgId: w.orgId,
          ...targetEntity({ documentId: w.documentId }),
          userId: w.userId,
          type,
          payload: { kind: w.kind, submissionId: w.submissionId, ...payload },
        });
}

/** The input of the integration call: an invoice, or a credit note with its parent. */
function inputsOf(
  loaded: Loaded,
  doc: Document,
  ctx: { orgId: string; orgTaxId: string | null; credentials: unknown },
  parentMark: string | null,
) {
  const rows = { doc, lines: loaded.lines, taxes: loaded.taxes };
  if (doc.kind === "invoice") {
    return { invoiceInput: toInvoiceInput(rows, ctx), creditInput: undefined };
  }
  const { parent } = loaded;
  const creditInput = toCreditNoteInput(rows, {
    ...ctx,
    parent: parent && {
      id: parent.id,
      number: parent.number,
      externalId: parentMark,
    },
  });
  return { invoiceInput: undefined, creditInput };
}

/** The integration's own check of the lines; a credit note is checked like an invoice. Returns the problem, or null. */
async function check(
  integration: Integration,
  input: IntegrationInvoiceInput | IntegrationCreditNoteInput,
): Promise<string | null> {
  if (!integration.validate) return null;
  const asInvoice = "invoice" in input ? input : asInvoiceInput(input);
  const validation = await integration
    .validate(asInvoice)
    .catch(() => ({ ok: false, errors: ["Validation could not run"] }));
  if (validation.ok) return null;
  return validation.errors?.join("; ") ?? "Validation failed";
}

/** One integration: refuse, preflight, open the attempt, call, store the outcome. */
async function sendTo(
  { run, orgId, userId, loaded, doc, refusal }: Job,
  integration: Integration,
): Promise<SubmitInvoiceResult> {
  const kind = integration.kind;
  const mine = loaded.perKind.get(kind)!;
  const base = {
    documentId: doc.id,
    orgId,
    countryCode: loaded.provider.code,
    kind,
  };
  if (!mine.hasCredentials) {
    return { kind, ok: false, error: `No ${integration.label} credentials` };
  }
  const failed = async (
    code: string | undefined,
    message: string,
  ): Promise<SubmitInvoiceResult> => {
    const row = await run((db) =>
      persistPreflightFailure(
        { ...base, errorCode: code, errorMessage: message },
        db,
      ),
    );
    return {
      kind,
      ok: false,
      submissionId: row.id,
      errorCode: code,
      error: message,
    };
  };
  if (refusal) return failed(refusal.code, refusal.message);
  const confirmed = await refuseIfConfirmed(
    run,
    orgId,
    { documentId: doc.id },
    kind,
  );
  if (confirmed) return confirmed;
  // The mapping needs the credited invoice's id at the authority: no call without it.
  if (doc.kind === "credit_note" && loaded.parent && !mine.parentMark) {
    return failed(
      PARENT_NOT_CONFIRMED_CODE,
      "The credited invoice has no confirmed copy here",
    );
  }

  const ctx = {
    orgId,
    orgTaxId: loaded.org.taxId,
    credentials: mine.credentials,
  };
  const { invoiceInput, creditInput } = inputsOf(
    loaded,
    doc,
    ctx,
    mine.parentMark,
  );
  const problem = await check(integration, invoiceInput ?? creditInput!);
  if (problem) return failed(undefined, problem);

  const writer = (submissionId: string) =>
    noteWriter({ orgId, userId, kind, documentId: doc.id, submissionId });
  const opened = await openAttempt({
    integration,
    input: invoiceInput,
    run,
    orgId,
    countryCode: loaded.provider.code,
    target: { documentId: doc.id },
    credId: mine.credId,
    userId,
    record: (db, entry) => recordActivityInTx(db, entry),
    // In the transaction that opens the attempt: no pending row without its entry.
    opened: (db, id) => writer(id)(db, ACTIVITY_TYPE.MYDATA_SUBMITTED, {}),
  });
  if (opened.done) return opened.done;
  const { submissionId } = opened;
  const attempt: Attempt = {
    submissionId,
    documentId: doc.id,
    token: opened.token,
  };
  const note = writer(submissionId);

  let result: IntegrationSubmitResult;
  try {
    assertOutsideTenantScope("The submission");
    result = invoiceInput
      ? await integration.submit!(invoiceInput)
      : await integration.submitCreditNote!(creditInput!);
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Submit threw";
    log.error("submit-document: threw", { ...base, errorMessage });
    const stored = await run(async (db) => {
      const mine = await finish(db, orgId, attempt, {
        status: STATUS.FAILED,
        errorMessage,
      });
      if (mine) await note(db, ACTIVITY_TYPE.MYDATA_FAILED, { errorMessage });
      return mine;
    });
    if (!stored) return takenOver(kind, submissionId);
    return { kind, ok: false, submissionId, error: errorMessage };
  }

  const stored = await run((db) =>
    storeOutcome(db, orgId, attempt, result, mine.credId, note),
  );
  if (stored === "taken") return takenOver(kind, submissionId);
  if (stored === "voided") {
    // Confirmed at the authority for a document voided meanwhile: the copy stays
    // confirmed so the cancel can take it, and the caller is told to cancel.
    return {
      kind,
      ok: false,
      submissionId,
      externalId: result.externalId,
      errorCode: VOIDED_DURING_SEND_CODE,
      error: "The document was voided while it was sent: cancel the copy",
    };
  }
  return {
    kind,
    ok: result.ok,
    submissionId,
    externalId: result.externalId,
    error: result.errorMessage,
    errorCode: result.errorCode,
  };
}

/** The outcome of the call and its activity, in one transaction. */
async function storeOutcome(
  db: Db,
  orgId: string,
  attempt: Attempt,
  result: IntegrationSubmitResult,
  credId: string | undefined,
  note: (
    db: Db,
    type: ActivityType,
    payload: Record<string, unknown>,
  ) => Promise<void>,
): Promise<"stored" | "taken" | "voided"> {
  const proof = {
    requestJson: result.requestPayload ?? null,
    responseJson: result.responsePayload ?? null,
  };
  if (!result.ok) {
    const { errorCode, errorMessage } = result;
    const mine = await finish(db, orgId, attempt, {
      status: STATUS.FAILED,
      errorCode,
      errorMessage,
      ...proof,
    });
    if (mine) {
      await note(db, ACTIVITY_TYPE.MYDATA_FAILED, { errorCode, errorMessage });
    }
    return mine ? "stored" : "taken";
  }
  const mine = await finish(db, orgId, attempt, {
    status: STATUS.CONFIRMED,
    externalId: result.externalId,
    qrUrl: result.qrUrl,
    ...proof,
    ...NO_ERROR,
    submittedAt: new Date(),
  });
  if (!mine) return "taken";
  await stamp(db, orgId, credId);
  await note(db, ACTIVITY_TYPE.MYDATA_CONFIRMED, {
    externalId: result.externalId,
  });
  const [doc] = await db
    .select({ status: documents.status })
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), eq(documents.id, attempt.documentId)),
    );
  return doc?.status === "void" ? "voided" : "stored";
}

/** The attempt this call opened: only it may write the outcome. */
interface Attempt {
  submissionId: string;
  documentId: string;
  token: Date;
}

/** Another call took the attempt over while the integration ran: its newer state stays. */
function takenOver(kind: string, submissionId: string): SubmitInvoiceResult {
  return {
    kind,
    ok: false,
    submissionId,
    errorCode: SEND_IN_PROGRESS_CODE,
    error: "The attempt was taken over while the call ran",
  };
}

/** Writes the end of an attempt (one call was made); false when the attempt is no longer the one this call opened. */
async function finish(
  db: Db,
  orgId: string,
  { submissionId, token }: Attempt,
  set: Partial<typeof submissions.$inferInsert>,
): Promise<boolean> {
  const rows = await db
    .update(submissions)
    .set({ ...set, attemptCount: 1, updatedAt: new Date() })
    .where(
      and(
        eq(submissions.id, submissionId),
        eq(submissions.orgId, orgId),
        eq(submissions.status, STATUS.PENDING),
        eq(submissions.updatedAt, token),
      ),
    )
    .returning({ id: submissions.id });
  return rows.length > 0;
}

/** A confirmed send proves the credential works. */
async function stamp(db: Db, orgId: string, credId?: string) {
  if (!credId) return;
  await db
    .update(countryIntegrationCredentials)
    .set({ lastValidatedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(countryIntegrationCredentials.id, credId),
        eq(countryIntegrationCredentials.orgId, orgId),
      ),
    );
}
