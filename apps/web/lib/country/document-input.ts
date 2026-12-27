import type {
  Document,
  DocumentLine,
  DocumentLineTax,
} from "@opentab/db/schema";
import type {
  IntegrationCreditNoteInput,
  IntegrationInvoiceInput,
} from "@opentab/country-kit";
import { isServiceUnit, sumAmounts, type UnitCode } from "@/lib/books";

/** An issued document as the submission reads it. */
export interface DocumentRows {
  doc: Document;
  lines: DocumentLine[];
  taxes: DocumentLineTax[];
}

interface Context {
  orgId: string;
  orgTaxId: string | null;
  credentials: unknown;
}

/** A VAT rate as an old line stored it: two decimals; a longer fraction stays, so the integration refuses it. */
const rateText = (rate: string) => rate.replace(/(\.\d\d)00$/, "$1");

/** The amounts per line: the VAT row of the line and net plus VAT as the line total. */
function itemsOf({ lines, taxes }: DocumentRows) {
  return [...lines]
    .sort((a, b) => a.position - b.position)
    .map((line) => {
      const vat = taxes.find(
        (t) => t.lineId === line.id && t.taxType === "vat",
      );
      const taxAmount = vat?.amount ?? "0.00";
      return {
        id: line.id,
        sortOrder: line.position,
        lineTotal: sumAmounts([line.netAmount, taxAmount]),
        taxRate: vat?.rate ? rateText(vat.rate) : "0",
        taxAmount,
        vatCategoryCode: vat?.categoryCode ?? null,
        exemptionReasonCode: vat?.exemptionReasonCode ?? null,
        unit: isServiceUnit(line.unitCode as UnitCode | null)
          ? "service"
          : null,
      };
    });
}

/** The counterparty as the document froze it, never the live contact. */
function counterparty(doc: Document) {
  const details = (doc.counterpartyDetails ?? {}) as Record<string, unknown>;
  const text = (key: string) =>
    typeof details[key] === "string" ? (details[key] as string) : null;
  return {
    contactVatNumber: doc.counterpartyTaxId,
    contactName: doc.counterpartyName ?? "",
    contactCountryCode: doc.counterpartyCountry,
    contactPostalCode: text("postalCode"),
    contactCity: text("city"),
  };
}

function numberOf(doc: Document): string {
  // An issued document always has its number; a null one means a wrong caller.
  if (doc.number === null) {
    throw new Error(`submit-document: ${doc.id} has no number`);
  }
  return doc.number;
}

export function toInvoiceInput(
  rows: DocumentRows,
  ctx: Context,
): IntegrationInvoiceInput {
  const { doc } = rows;
  return {
    orgId: ctx.orgId,
    orgTaxId: ctx.orgTaxId,
    invoice: {
      id: doc.id,
      invoiceNumber: numberOf(doc),
      issueDate: doc.issueDate,
      currencyCode: doc.currencyCode,
      subtotal: doc.taxExclusiveTotal,
      taxAmount: doc.vatTotal,
      total: doc.taxInclusiveTotal,
      ...counterparty(doc),
    },
    items: itemsOf(rows),
    credentials: ctx.credentials,
  };
}

/** A credit note as the invoice check reads it: the same counterparty, lines and totals. */
export function asInvoiceInput(
  input: IntegrationCreditNoteInput,
): IntegrationInvoiceInput {
  const { creditNoteNumber, reason: _reason, ...header } = input.creditNote;
  return {
    orgId: input.orgId,
    orgTaxId: input.orgTaxId,
    invoice: { ...header, invoiceNumber: creditNoteNumber },
    items: input.items,
    credentials: input.credentials,
  };
}

export function toCreditNoteInput(
  rows: DocumentRows,
  ctx: Context & {
    parent: {
      id: string;
      number: string | null;
      externalId: string | null;
    } | null;
  },
): IntegrationCreditNoteInput {
  const { doc } = rows;
  return {
    orgId: ctx.orgId,
    orgTaxId: ctx.orgTaxId,
    creditNote: {
      id: doc.id,
      creditNoteNumber: numberOf(doc),
      issueDate: doc.issueDate,
      currencyCode: doc.currencyCode,
      subtotal: doc.taxExclusiveTotal,
      taxAmount: doc.vatTotal,
      total: doc.taxInclusiveTotal,
      ...counterparty(doc),
      reason: doc.reason ?? "",
    },
    parentInvoice: ctx.parent && {
      id: ctx.parent.id,
      invoiceNumber: ctx.parent.number,
      externalId: ctx.parent.externalId,
    },
    items: itemsOf(rows),
    credentials: ctx.credentials,
  };
}
