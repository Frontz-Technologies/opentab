import { createHmac } from "node:crypto";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import {
  CREDENTIALS_UNREADABLE_MESSAGE,
  MISSING_PARENT_MARK_MESSAGE,
  NO_TAX_ID_MESSAGE,
  SEND_UNCLEAR_CODE,
  VAT_RATE_NOT_SUPPORTED_MESSAGE,
  type FindSentResult,
  type Integration,
  type IntegrationCreditNoteInput,
  type IntegrationInvoiceInput,
  type IntegrationSubmitResult,
  type IntegrationValidateResult,
} from "@opentab/country-kit";
import { db } from "@/lib/db";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { escapeHtml } from "@/components/invoicing/sale-pdf-parts";
import { mydataTransport } from "./transport";
import {
  MYDATA_HOSTS,
  MyDataClient,
  MyDataApiError,
} from "@opentab/country-gr/mydata";
import {
  classifyTransportError,
  MyDataTransportError,
} from "@opentab/country-gr/mydata";
import { decryptCredentials } from "./inbound/credentials";
import { findSentInvoice, isCancelledAt } from "./inbound/find-sent";
import { resolveDocumentType } from "@opentab/country-gr/mydata";
import { buildCounterpart, resolveCounterpartCountry } from "./counterpart";
import { lineNet, lineRefusal, type LineItem } from "./line-check";
import {
  resolveClassification,
  vatCategoryForRate,
} from "@opentab/country-gr/mydata";
import type {
  MyDataConfig,
  MyDataInvoice,
  MyDataInvoiceDetail,
} from "@opentab/country-gr/mydata";
import { createLogger } from "@/lib/logging";

import {
  onMydataCredentialsRemoved,
  onMydataCredentialsSaved,
} from "./inbound/credential-hooks";
import { runMydataIntegrationSync } from "./inbound/job";
import { MYDATA_SYNC_EVERY_MS } from "./inbound/sync-interval";

export { onMydataCredentialsRemoved, onMydataCredentialsSaved };
export { setStartDate } from "./inbound/sync";
export { isValidStartDate } from "./inbound/cursor";
export { encrypt } from "./encryption";
export { rescanHistory } from "./inbound/start-date";
export { getSyncStatus, isSyncRunning } from "./inbound/status";
export { confirmMarkPaid, previewMarkPaid } from "./inbound/mark-paid";
export type { MarkPaidPreview } from "./inbound/mark-paid";
export { fillMissingVat } from "./inbound/fill-vat";
export { prepareReceivedFromRow } from "./inbound/received-builder";
export { listBatchInvoices, listBulkBatches } from "./inbound/bulk-history";
export type { BatchInvoice } from "./inbound/bulk-history";

const log = createLogger("mydata");

async function findParentMark(
  orgId: string,
  parentInvoiceId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ externalId: countryIntegrationSubmissions.externalId })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        eq(countryIntegrationSubmissions.invoiceId, parentInvoiceId),
        eq(countryIntegrationSubmissions.kind, "mydata"),
        eq(
          countryIntegrationSubmissions.status,
          COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
        ),
      ),
    )
    .orderBy(desc(countryIntegrationSubmissions.submittedAt))
    .limit(1);
  return row?.externalId ?? null;
}

/** The parent's MARK: the one core read from the confirmed attempt, else the old lookup. */
async function parentMarkOf(
  orgId: string,
  parent: { id: string; externalId?: string | null },
): Promise<string | null> {
  return parent.externalId ?? findParentMark(orgId, parent.id);
}

/**
 * Shared by invoices and credit notes; the only place a line becomes a myDATA
 * detail, so line-level fields like VAT exemption category go here.
 */
function buildInvoiceDetails(
  items: LineItem[],
  classification: { category: string; type: string },
): MyDataInvoiceDetail[] {
  return items
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((item, idx) => {
      const vatCategory = vatCategoryForRate(item.taxRate);
      // `lineRefusal` stops such a line first; never send a guessed category.
      if (vatCategory === null) throw new Error(VAT_RATE_NOT_SUPPORTED_MESSAGE);
      const netValue = lineNet(item);
      return {
        lineNumber: idx + 1,
        netValue,
        vatCategory,
        vatAmount: item.taxAmount,
        incomeClassification: {
          classificationType: classification.type,
          classificationCategory: classification.category,
          amount: netValue,
        },
      };
    });
}

function buildMyDataCreditNote(
  input: IntegrationCreditNoteInput,
  documentType: string,
  classification: { category: string; type: string },
  counterpartCountry: string,
  parentMark: string | null,
): MyDataInvoice {
  const { creditNote, items, orgTaxId } = input;
  const series = creditNote.creditNoteNumber.replace(/[-\d]+$/, "") || "CN";

  const invoiceDetails = buildInvoiceDetails(items, classification);

  return {
    issuer: { vatNumber: orgTaxId ?? "", country: "GR", branch: 0 },
    counterpart: buildCounterpart(creditNote, counterpartCountry),
    invoiceHeader: {
      series,
      aa: creditNote.creditNoteNumber,
      issueDate: creditNote.issueDate,
      invoiceType: documentType,
      currency: creditNote.currencyCode,
    },
    correlatedInvoices: parentMark ? [parentMark] : undefined,
    paymentMethods: [{ type: 5, amount: creditNote.total }],
    invoiceDetails,
    invoiceSummary: {
      totalNetValue: creditNote.subtotal,
      totalVatAmount: creditNote.taxAmount,
      totalWithheldAmount: "0.00",
      totalFeesAmount: "0.00",
      totalStampDutyAmount: "0.00",
      totalOtherTaxesAmount: "0.00",
      totalDeductionsAmount: "0.00",
      totalGrossValue: creditNote.total,
      incomeClassification: {
        classificationType: classification.type,
        classificationCategory: classification.category,
        amount: creditNote.subtotal,
      },
    },
  };
}

/** Series of an invoice number: the number without its trailing digits and dashes. */
function invoiceSeries(invoiceNumber: string): string {
  return invoiceNumber.replace(/[-\d]+$/, "") || "INV";
}

/**
 * Document type, classification and counterpart country of an invoice. Send
 * and `findSent` both use it, so the lookup asks for what was sent.
 */
function resolveInvoiceKind(input: IntegrationInvoiceInput) {
  const isService = input.items.some(
    (i) => i.unit === "hour" || i.unit === "day" || i.unit === "service",
  );
  const counterpartCountry = resolveCounterpartCountry(
    input.invoice.contactCountryCode,
    input.invoice.contactVatNumber,
  );
  const documentType = resolveDocumentType({
    contactCountryCode: counterpartCountry,
    contactVatNumber: input.invoice.contactVatNumber,
    isService,
    isCreditNote: false,
    relatedInvoiceId: null,
  });
  return {
    documentType,
    counterpartCountry,
    classification: resolveClassification(documentType, isService),
  };
}

function buildMyDataInvoice(
  input: IntegrationInvoiceInput,
  documentType: string,
  classification: { category: string; type: string },
  counterpartCountry: string,
): MyDataInvoice {
  const { invoice, items, orgTaxId, credentials: _c } = input;
  const series = invoiceSeries(invoice.invoiceNumber);

  const invoiceDetails = buildInvoiceDetails(items, classification);

  return {
    issuer: {
      vatNumber: orgTaxId ?? "",
      country: "GR",
      branch: 0,
    },
    counterpart: buildCounterpart(invoice, counterpartCountry),
    invoiceHeader: {
      series,
      aa: invoice.invoiceNumber,
      issueDate: invoice.issueDate,
      invoiceType: documentType,
      currency: invoice.currencyCode,
    },
    paymentMethods: [{ type: 5, amount: invoice.total }],
    invoiceDetails,
    invoiceSummary: {
      totalNetValue: invoice.subtotal,
      totalVatAmount: invoice.taxAmount,
      totalWithheldAmount: "0.00",
      totalFeesAmount: "0.00",
      totalStampDutyAmount: "0.00",
      totalOtherTaxesAmount: "0.00",
      totalDeductionsAmount: "0.00",
      totalGrossValue: invoice.total,
      incomeClassification: {
        classificationType: classification.type,
        classificationCategory: classification.category,
        amount: invoice.subtotal,
      },
    },
  };
}

const mydataConfigSchema = z.object({
  aadeUserId: z.string().min(1),
  subscriptionKey: z.string().min(1),
  environment: z.enum(["sandbox", "production"]),
});

/**
 * The code and text stored when a send throws, as `submit` stores them. After
 * the request left, a failure may still have been accepted: only an HTTP answer
 * below 500 is a clear refusal.
 */
function failedSendCode(error: unknown): {
  errorCode: string;
  errorMessage: string;
} {
  const errorMessage =
    error instanceof MyDataApiError
      ? `HTTP ${error.statusCode}: ${error.message}`
      : error instanceof MyDataTransportError
        ? error.storedMessage
        : error instanceof Error
          ? error.message
          : "Unknown error";
  const refusedStatus =
    error instanceof MyDataApiError &&
    typeof error.statusCode === "number" &&
    error.statusCode < 500
      ? error.statusCode
      : null;
  return {
    errorCode:
      refusedStatus === null ? SEND_UNCLEAR_CODE : `HTTP_${refusedStatus}`,
    errorMessage,
  };
}

/**
 * A refused cancel may follow a cancel that got through but was never stored:
 * if myDATA lists the invoice as cancelled, the cancel is done.
 */
async function alreadyCancelled(
  config: MyDataConfig,
  mark: string,
  refused: IntegrationSubmitResult,
): Promise<IntegrationSubmitResult> {
  if (!(await isCancelledAt(config, mark))) return refused;
  return {
    ok: true,
    externalId: mark,
    responsePayload: { alreadyCancelled: true },
  };
}

export const MydataIntegration: Integration = {
  kind: "mydata",
  label: "myDATA (AADE)",
  description: "Submits Greek invoices to the AADE e-invoicing platform",

  requiresCredentials: true,
  // 1 to 19 digits, never 0: what `isCancelledAt` accepts.
  externalIdPattern: /^[1-9][0-9]{0,18}$/,
  configSchema: mydataConfigSchema,
  publicFields: ["aadeUserId", "environment"],
  outboundHosts: [...MYDATA_HOSTS],

  async validateCredentials(raw, ctx): Promise<IntegrationValidateResult> {
    let config: MyDataConfig;
    try {
      config = decryptCredentials(raw);
    } catch (error) {
      log.error("validateCredentials: decrypt failed", {
        orgId: ctx.orgId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return { ok: false, errors: ["decrypt_failed"] };
    }

    if (!config.aadeUserId || !config.subscriptionKey) {
      log.warn("validateCredentials: missing fields", {
        orgId: ctx.orgId,
        environment: config.environment,
      });
      return { ok: false, errors: ["invalid_credentials"] };
    }

    try {
      const client = new MyDataClient(config, mydataTransport);
      await client.checkCredentials();
      log.info("validateCredentials: ok", {
        orgId: ctx.orgId,
        environment: config.environment,
      });
      return { ok: true };
    } catch (error) {
      if (error instanceof MyDataApiError) {
        if (error.statusCode === 401 || error.statusCode === 403) {
          log.warn("validateCredentials: invalid credentials", {
            orgId: ctx.orgId,
            status: error.statusCode,
          });
          return { ok: false, errors: ["invalid_credentials"] };
        }
        log.error("validateCredentials: non-auth HTTP error", {
          orgId: ctx.orgId,
          status: error.statusCode,
        });
        return { ok: false, errors: ["service_error"] };
      }
      const code = classifyTransportError(error);
      log.error("validateCredentials: transport error", {
        orgId: ctx.orgId,
        code,
      });
      // Only a fixed code goes to the browser (translated there): raw errors
      // can name hosts.
      return { ok: false, errors: ["unreachable"] };
    }
  },

  async validate(input): Promise<IntegrationValidateResult> {
    const errors: string[] = [];
    if (!input.orgTaxId) errors.push("Organisation has no tax ID");
    if (!input.invoice.invoiceNumber) errors.push("Invoice has no number");
    if (input.items.length === 0) errors.push("Invoice has no items");
    const refusal = lineRefusal(input.items, input.invoice);
    if (refusal) errors.push(refusal.errorMessage);
    return {
      ok: errors.length === 0,
      errors: errors.length ? errors : undefined,
    };
  },

  async submit(input): Promise<IntegrationSubmitResult> {
    if (!input.orgTaxId) {
      return {
        ok: false,
        errorCode: "NO_TAX_ID",
        errorMessage: "Organisation has no tax ID",
      };
    }

    const { documentType, classification, counterpartCountry } =
      resolveInvoiceKind(input);

    const myDataInvoice = buildMyDataInvoice(
      input,
      documentType,
      classification,
      counterpartCountry,
    );

    let config: MyDataConfig;
    try {
      config = decryptCredentials(input.credentials);
    } catch (error) {
      log.error("submit: decrypt failed", {
        orgId: input.orgId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return {
        ok: false,
        errorCode: "DECRYPT_FAILED",
        errorMessage: "Unable to decrypt credentials — contact support",
      };
    }

    try {
      const client = new MyDataClient(config, mydataTransport);
      const { results, requestXml, responseXml } = await client.sendInvoices([
        myDataInvoice,
      ]);
      const result = results[0];

      if (result.statusCode === "Success") {
        return {
          ok: true,
          externalId: result.invoiceMark,
          qrUrl: result.qrUrl,
          requestPayload: {
            documentType,
            classificationCategory: classification.category,
            classificationType: classification.type,
            paymentMethod: 5,
            invoiceUid: result.invoiceUid,
            xml: requestXml,
          },
          responsePayload: { xml: responseXml },
        };
      }

      const errorMsg =
        result.errors?.map((e) => e.message).join("; ") ?? "Unknown error";
      // A reply with no AADE error code says nothing clear: it may have been accepted.
      const errorCode = result.errors?.[0]?.code ?? SEND_UNCLEAR_CODE;
      return {
        ok: false,
        errorCode,
        errorMessage: errorMsg,
        requestPayload: {
          documentType,
          classificationCategory: classification.category,
          classificationType: classification.type,
          paymentMethod: 5,
          xml: requestXml,
        },
        responsePayload: { xml: responseXml },
      };
    } catch (error) {
      const errorMsg =
        error instanceof MyDataApiError
          ? `HTTP ${error.statusCode}: ${error.message}`
          : error instanceof MyDataTransportError
            ? error.storedMessage
            : error instanceof Error
              ? error.message
              : "Unknown error";
      // After the request left, a failure may still have been accepted: only
      // an HTTP answer below 500 is a clear refusal.
      const refusedStatus =
        error instanceof MyDataApiError &&
        typeof error.statusCode === "number" &&
        error.statusCode < 500
          ? error.statusCode
          : null;
      return {
        ok: false,
        errorCode:
          refusedStatus === null ? SEND_UNCLEAR_CODE : `HTTP_${refusedStatus}`,
        errorMessage: errorMsg,
      };
    }
  },

  accountOf(credentials) {
    try {
      const { environment, aadeUserId } = decryptCredentials(credentials);
      // Keyed with the server secret, so renewing the subscription key keeps the account.
      const secret = process.env.ENCRYPTION_KEY;
      if (!secret) return null;
      const user = createHmac("sha256", secret)
        .update(aadeUserId)
        .digest("hex")
        .slice(0, 16);
      return `${environment}:${user}`;
    } catch {
      return null;
    }
  },

  async findSent(input): Promise<FindSentResult> {
    // "Not found" is safe only when the lookup could have found it.
    const { invoiceNumber, issueDate } = input.invoice;
    if (!input.orgTaxId || !invoiceNumber || !issueDate) {
      return { state: "unknown" };
    }
    let config: MyDataConfig;
    try {
      config = decryptCredentials(input.credentials);
    } catch {
      return { state: "unknown" };
    }
    const { documentType } = resolveInvoiceKind(input);
    const found = await findSentInvoice(config, {
      series: invoiceSeries(input.invoice.invoiceNumber),
      aa: input.invoice.invoiceNumber,
      issueDate: input.invoice.issueDate,
      invoiceType: documentType,
      issuerVatNumber: input.orgTaxId,
      total: input.invoice.total,
    });
    return found.state === "found" ? { ...found, documentType } : found;
  },

  async submitCreditNote(
    input: IntegrationCreditNoteInput,
  ): Promise<IntegrationSubmitResult> {
    if (!input.orgTaxId) {
      return {
        ok: false,
        errorCode: "NO_TAX_ID",
        errorMessage: NO_TAX_ID_MESSAGE,
      };
    }

    // Invoices are stopped in `validate`; a credit note has no preflight.
    const refusal = lineRefusal(input.items, input.creditNote);
    if (refusal) return { ok: false, ...refusal };

    const isService = input.items.some(
      (i) => i.unit === "hour" || i.unit === "day" || i.unit === "service",
    );

    const counterpartCountry = resolveCounterpartCountry(
      input.creditNote.contactCountryCode,
      input.creditNote.contactVatNumber,
    );
    const documentType = resolveDocumentType({
      contactCountryCode: counterpartCountry,
      contactVatNumber: input.creditNote.contactVatNumber,
      isService,
      isCreditNote: true,
      relatedInvoiceId: input.parentInvoice?.id ?? null,
    });

    const classification = resolveClassification(documentType, isService);

    let parentMark: string | null = null;
    if (input.parentInvoice && documentType === "5.1") {
      parentMark = await parentMarkOf(input.orgId, input.parentInvoice);
      if (!parentMark) {
        log.warn("submitCreditNote: parent has no confirmed MARK", {
          orgId: input.orgId,
          parentInvoiceId: input.parentInvoice.id,
          creditNoteId: input.creditNote.id,
        });
        return {
          ok: false,
          errorCode: "MISSING_PARENT_MARK",
          errorMessage: MISSING_PARENT_MARK_MESSAGE,
        };
      }
    }

    const myDataInvoice = buildMyDataCreditNote(
      input,
      documentType,
      classification,
      counterpartCountry,
      parentMark,
    );

    let config: MyDataConfig;
    try {
      config = decryptCredentials(input.credentials);
    } catch (error) {
      log.error("submitCreditNote: decrypt failed", {
        orgId: input.orgId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return {
        ok: false,
        errorCode: "DECRYPT_FAILED",
        errorMessage: CREDENTIALS_UNREADABLE_MESSAGE,
      };
    }

    try {
      const client = new MyDataClient(config, mydataTransport);
      const { results, requestXml, responseXml } = await client.sendInvoices([
        myDataInvoice,
      ]);
      const result = results[0];

      if (result.statusCode === "Success") {
        return {
          ok: true,
          externalId: result.invoiceMark,
          qrUrl: result.qrUrl,
          requestPayload: {
            documentType,
            classificationCategory: classification.category,
            classificationType: classification.type,
            paymentMethod: 5,
            invoiceUid: result.invoiceUid,
            parentMark,
            xml: requestXml,
          },
          responsePayload: { xml: responseXml },
        };
      }

      const errorMsg =
        result.errors?.map((e) => e.message).join("; ") ?? "Unknown error";
      // A reply with no AADE error code says nothing clear: it may have been accepted.
      const errorCode = result.errors?.[0]?.code ?? SEND_UNCLEAR_CODE;
      return {
        ok: false,
        errorCode,
        errorMessage: errorMsg,
        requestPayload: {
          documentType,
          classificationCategory: classification.category,
          classificationType: classification.type,
          paymentMethod: 5,
          parentMark,
          xml: requestXml,
        },
        responsePayload: { xml: responseXml },
      };
    } catch (error) {
      return { ok: false, ...failedSendCode(error) };
    }
  },

  async cancel({
    externalId,
    orgId,
    credentials,
  }): Promise<IntegrationSubmitResult> {
    let config: MyDataConfig;
    try {
      config = decryptCredentials(credentials);
    } catch (error) {
      log.error("cancel: decrypt failed", {
        orgId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return {
        ok: false,
        errorMessage: "Unable to decrypt credentials — contact support",
      };
    }
    try {
      const client = new MyDataClient(config, mydataTransport);
      const { result, responseXml } = await client.cancelInvoice(externalId);
      if (result.statusCode === "Success") {
        return {
          ok: true,
          externalId: result.invoiceMark,
          responsePayload: {
            xml: responseXml,
            cancellationMark: result.invoiceMark,
          },
        };
      }
      const errorMsg =
        result.errors?.map((e) => e.message).join("; ") ?? "Unknown error";
      return await alreadyCancelled(config, externalId, {
        ok: false,
        errorMessage: errorMsg,
      });
    } catch (error) {
      const errorMsg =
        error instanceof MyDataTransportError
          ? error.storedMessage
          : error instanceof Error
            ? error.message
            : "Unknown error";
      return await alreadyCancelled(config, externalId, {
        ok: false,
        errorMessage: errorMsg,
      });
    }
  },

  async renderOnPdf({ submission }) {
    const qrUrl =
      submission.qrUrl && /^https?:\/\//i.test(submission.qrUrl)
        ? submission.qrUrl
        : null;
    if (!submission.externalId && !qrUrl) return "";
    const parts: string[] = [];
    if (submission.externalId) {
      parts.push(
        `<div class="mydata-stamp" style="background:#f3f4f6;border-radius:6px;padding:8px 12px;display:inline-block;margin-top:4px;">
          <div class="mark-label" style="font-size:10px;color:#6b7280;text-transform:uppercase;letter-spacing:0.05em;">MARK</div>
          <div class="mark-number" style="font-family:monospace;font-size:14px;color:#1a1a2e;font-weight:600;">${escapeHtml(submission.externalId)}</div>
        </div>`,
      );
    }
    if (qrUrl) {
      const { generateMyDataQR } = await import("./qr");
      const dataUrl = await generateMyDataQR(qrUrl);
      parts.push(
        `<div class="mydata-footer" style="margin-top:30px;display:flex;justify-content:flex-end;align-items:flex-end;gap:12px;">
          <div>
            <img src="${dataUrl}" alt="myDATA QR" width="80" height="80" />
            <span class="qr-label" style="font-size:9px;color:#6b7280;display:block;text-align:center;margin-top:4px;">Verify on myDATA</span>
          </div>
        </div>`,
      );
    }
    return parts.join("\n");
  },

  settingsPage: {
    slug: "mydata",
    component: "./settings-form",
  },

  sync: { everyMs: MYDATA_SYNC_EVERY_MS, run: runMydataIntegrationSync },
  onCredentialsSaved: onMydataCredentialsSaved,
  onCredentialsRemoved: onMydataCredentialsRemoved,
};
