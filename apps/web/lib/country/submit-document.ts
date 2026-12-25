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
  NO_CREDENTIALS_CODE,
  PARENT_NOT_CONFIRMED_CODE,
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
  sentIssuerOf,
  type SentIssuer,
  refuseIfConfirmed,
  type Run,
} from "./retry-check";
import { targetEntity } from "./submission-target";
import {
  AfterAttemptError,
  storeOutcome,
  takenOver,
  voidedResult,
  type Attempt,
} from "./submit-outcome";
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

/** The input of a lookup ("is this invoice at the authority?"), read in one scope; null for anything but an invoice. */
export async function lookupInput(
  db: Db,
  orgId: string,
  documentId: string,
  credentials: unknown,
): Promise<IntegrationInvoiceInput | null> {
  const loaded = await load(db, orgId, documentId);
  if (!loaded?.doc || loaded.doc.kind !== "invoice") return null;
  const rows = { doc: loaded.doc, lines: loaded.lines, taxes: loaded.taxes };
  return toInvoiceInput(rows, {
    orgId,
    orgTaxId: loaded.org.taxId,
    credentials,
  });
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
  /** The issuer and account this send goes out under, per integration. */
  issuerFor: (
    integration: Integration,
    credentials: unknown,
  ) => SentIssuer | null;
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
  const job: Job = {
    run,
    orgId,
    userId,
    loaded,
    doc,
    refusal: refusalOf({ ...loaded, doc }),
    issuerFor: (integration, credentials) =>
      sentIssuerOf(
        loaded.org.taxId,
        loaded.org.countryCode,
        integration,
        credentials,
      ),
  };
  const results: SubmitInvoiceResult[] = [];
  for (const integration of provider.integrations) {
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
  const validation = await integration
    .validate("invoice" in input ? input : asInvoiceInput(input))
    .catch(() => ({ ok: false, errors: ["Validation could not run"] }));
  if (validation.ok) return null;
  return validation.errors?.join("; ") ?? "Validation failed";
}

/** One integration: refuse, preflight, open the attempt, call, store the outcome. */
async function sendTo(
  { run, orgId, userId, loaded, doc, refusal, issuerFor }: Job,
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
    return {
      kind,
      ok: false,
      errorCode: NO_CREDENTIALS_CODE,
      error: `No ${integration.label} credentials`,
    };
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
  const issuer = issuerFor(integration, mine.credentials);
  const opened = await openAttempt({
    integration,
    input: invoiceInput,
    run,
    orgId,
    countryCode: loaded.provider.code,
    target: { documentId: doc.id },
    credId: mine.credId,
    userId,
    issuer,
    record: (db, entry) => recordActivityInTx(db, entry),
    opened: (db, id) => writer(id)(db, ACTIVITY_TYPE.MYDATA_SUBMITTED, {}),
  });
  if (opened.done) return opened.done;
  const { submissionId, token } = opened;
  const attempt: Attempt = { submissionId, documentId: doc.id, token, issuer };
  const note = writer(submissionId);
  try {
    return await callAndStore({
      run,
      integration,
      attempt,
      note,
      base,
      credId: mine.credId,
      inputs: { invoiceInput, creditInput },
    });
  } catch (error) {
    // The attempt row exists now: the caller must not send again.
    throw new AfterAttemptError(error);
  }
}

/** The integration call, with no scope open, and its outcome stored under the attempt's claim. */
async function callAndStore({
  run,
  integration,
  attempt,
  note,
  base,
  credId,
  inputs: { invoiceInput, creditInput },
}: {
  run: Run;
  integration: Integration;
  attempt: Attempt;
  note: Note;
  base: {
    orgId: string;
    documentId: string;
    countryCode: string;
    kind: string;
  };
  credId: string | undefined;
  inputs: {
    invoiceInput: IntegrationInvoiceInput | undefined;
    creditInput: IntegrationCreditNoteInput | undefined;
  };
}): Promise<SubmitInvoiceResult> {
  const { orgId } = base;
  const { kind } = integration;
  const { submissionId } = attempt;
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
    const stored = await run((db) =>
      storeOutcome(
        db,
        orgId,
        attempt,
        { ok: false, errorMessage },
        undefined,
        note,
      ),
    );
    if (stored === "taken") return takenOver(kind, submissionId);
    return { kind, ok: false, submissionId, error: errorMessage };
  }

  const stored = await run((db) =>
    storeOutcome(db, orgId, attempt, result, credId, note),
  );
  if (stored === "taken") return takenOver(kind, submissionId);
  if (stored === "voided") return voidedResult(kind, submissionId, result);
  return {
    kind,
    ok: result.ok,
    submissionId,
    externalId: result.externalId,
    error: result.errorMessage,
    errorCode: result.errorCode,
  };
}
