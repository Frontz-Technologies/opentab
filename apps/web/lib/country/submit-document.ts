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
import type { IntegrationSubmitResult } from "@opentab/country-kit";
import { getCountryProvider } from "@/lib/country";
import {
  DIRECT_SUBMISSION_DISABLED_CODE,
  DOCUMENT_KIND_NOT_SUPPORTED_CODE,
  SEVERAL_PARENTS_NOT_SUPPORTED_CODE,
  TAXES_NOT_SUPPORTED_CODE,
  isDirectSubmissionEnabled,
} from "@/lib/config";
import { recordActivityInTx } from "@/lib/activities/record";
import { ACTIVITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { assertOutsideTenantScope, type inOrg } from "@/lib/tenancy";
import { toCreditNoteInput, toInvoiceInput } from "./document-input";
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
  if (!loaded) return [{ kind: "unknown", ok: false, error: "Not found" }];
  const { org, provider, doc } = loaded;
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
  if (!doc) return [{ kind: "unknown", ok: false, error: "Not found" }];
  if (
    doc.status !== "issued" ||
    doc.issuer !== "opentab" ||
    doc.deletedAt !== null
  ) {
    return [notSendableResult("unknown")];
  }
  const refusal = refusalOf({ ...loaded, doc });
  const results: SubmitInvoiceResult[] = [];
  for (const integration of provider.integrations) {
    if (!integration.submit && !integration.submitCreditNote) continue;
    const mine = loaded.perKind.get(integration.kind)!;
    const base = {
      documentId,
      orgId,
      countryCode: provider.code,
      kind: integration.kind,
    };
    if (!mine.hasCredentials) {
      results.push({
        kind: integration.kind,
        ok: false,
        error: `No ${integration.label} credentials`,
      });
      continue;
    }
    const failed = async (code: string | undefined, message: string) => {
      const row = await run((db) =>
        persistPreflightFailure(
          { ...base, errorCode: code, errorMessage: message },
          db,
        ),
      );
      results.push({
        kind: integration.kind,
        ok: false,
        submissionId: row.id,
        errorCode: code,
        error: message,
      });
    };
    if (refusal) {
      await failed(refusal.code, refusal.message);
      continue;
    }
    const confirmed = await refuseIfConfirmed(
      run,
      orgId,
      { documentId },
      integration.kind,
    );
    if (confirmed) {
      results.push(confirmed);
      continue;
    }
    const ctx = { orgId, orgTaxId: org.taxId, credentials: mine.credentials };
    const isInvoice = doc.kind === "invoice";
    const rows = { doc, lines: loaded.lines, taxes: loaded.taxes };
    const invoiceInput = isInvoice ? toInvoiceInput(rows, ctx) : undefined;
    const creditInput = isInvoice
      ? undefined
      : toCreditNoteInput(rows, {
          ...ctx,
          parent: loaded.parent && {
            id: loaded.parent.id,
            number: loaded.parent.number,
            externalId: mine.parentMark,
          },
        });
    if (invoiceInput && integration.validate) {
      const validation = await integration
        .validate(invoiceInput)
        .catch(() => ({ ok: false, errors: ["Validation could not run"] }));
      if (!validation.ok) {
        await failed(
          undefined,
          validation.errors?.join("; ") ?? "Validation failed",
        );
        continue;
      }
    }

    const opened = await openAttempt({
      integration,
      input: invoiceInput,
      run,
      orgId,
      countryCode: provider.code,
      target: { documentId },
      credId: mine.credId,
      userId,
      record: (db, entry) => recordActivityInTx(db, entry),
    });
    if (opened.done) {
      results.push(opened.done);
      continue;
    }
    const submissionId = opened.submissionId;
    const mydata = integration.kind === "mydata";
    const entity = targetEntity({ documentId });
    const note = (
      db: Db,
      type: (typeof ACTIVITY_TYPE)[keyof typeof ACTIVITY_TYPE],
      payload: Record<string, unknown>,
    ) =>
      mydata
        ? recordActivityInTx(db, {
            orgId,
            ...entity,
            userId,
            type,
            payload: { kind: integration.kind, submissionId, ...payload },
          })
        : Promise.resolve();
    await run((db) => note(db, ACTIVITY_TYPE.MYDATA_SUBMITTED, {}));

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
      await run(async (db) => {
        await finish(db, orgId, submissionId, {
          status: STATUS.FAILED,
          errorMessage,
        });
        await note(db, ACTIVITY_TYPE.MYDATA_FAILED, { errorMessage });
      });
      results.push({
        kind: integration.kind,
        ok: false,
        submissionId,
        error: errorMessage,
      });
      continue;
    }

    await run(async (db) => {
      if (result.ok) {
        await finish(db, orgId, submissionId, {
          status: STATUS.CONFIRMED,
          externalId: result.externalId,
          qrUrl: result.qrUrl,
          requestJson: result.requestPayload ?? null,
          responseJson: result.responsePayload ?? null,
          ...NO_ERROR,
          submittedAt: new Date(),
        });
        await stamp(db, orgId, mine.credId);
        await note(db, ACTIVITY_TYPE.MYDATA_CONFIRMED, {
          externalId: result.externalId,
        });
      } else {
        await finish(db, orgId, submissionId, {
          status: STATUS.FAILED,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
          requestJson: result.requestPayload ?? null,
          responseJson: result.responsePayload ?? null,
        });
        await note(db, ACTIVITY_TYPE.MYDATA_FAILED, {
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
        });
      }
    });
    results.push({
      kind: integration.kind,
      ok: result.ok,
      submissionId,
      externalId: result.externalId,
      error: result.errorMessage,
      errorCode: result.errorCode,
    });
  }
  return results;
}

/** Writes the end of an attempt: one call was made. */
function finish(
  db: Db,
  orgId: string,
  submissionId: string,
  set: Partial<typeof submissions.$inferInsert>,
) {
  return db
    .update(submissions)
    .set({ ...set, attemptCount: 1, updatedAt: new Date() })
    .where(and(eq(submissions.id, submissionId), eq(submissions.orgId, orgId)));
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
