// Stores an issued myDATA invoice or credit note in `document`: amounts as
// recorded, paid on the spot when the source says so, linked to its source row
// and to the documents it credits, all in one transaction. One function for
// both kinds; the same MARK again finds the stored document and pays nothing
// twice. Nothing here sends anything to the tax authority.

import { and, eq, inArray, sql } from "drizzle-orm";
import {
  documentLinks,
  documents,
  INBOUND_DOCUMENT_LINK_METHOD,
  inboundDocuments,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createDocumentLink,
  createDocumentOnce,
  InvalidLinkError,
  recordPayment,
} from "@/lib/books";
import {
  linkDocumentToCreditNote,
  linkDocumentToInvoice,
} from "@/lib/documents";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { clientContactFor } from "./contacts";
import {
  assertEuroOrganisation,
  buildErrorOf,
  invoiceIdempotencyKey,
  isPaidOnSpot,
  plusDays,
} from "./issued-builder";
import { toCents, ZERO } from "./money-cents";
import { BuildError } from "./received-builder";
import { saleDocumentInput } from "./sale-document-input";
import { checkLineTotals } from "./vat-groups";

/** Days from the issue date to the due date: AADE has none. */
const DUE_DAYS = 30;

type SaleKind = "invoice" | "credit_note";
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The stored invoice documents named by these MARKs, whoever issued them. */
async function invoicesOfMarks(
  tx: Tx,
  orgId: string,
  source: string,
  marks: string[],
) {
  if (marks.length === 0) return [];
  return tx
    .select({
      id: documents.id,
      taxInclusiveTotal: documents.taxInclusiveTotal,
      payableTotal: documents.payableTotal,
    })
    .from(inboundDocuments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboundDocuments.orgId),
        eq(documents.id, inboundDocuments.documentId),
      ),
    )
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, source),
        inArray(inboundDocuments.externalRef, marks),
        eq(documents.kind, "invoice"),
      ),
    );
}

/**
 * Links a credit note to the invoices it names. One invoice: the credit's
 * amount, or the invoice's payable total when both have the same tax-inclusive
 * total (a full credit of an invoice with withheld tax). Several (`named`
 * counts the MARKs, also of invoices not read yet): no amount, the share of
 * each is not known. A pair already linked or refused is left.
 */
async function linkCredit(
  tx: Tx,
  orgId: string,
  credit: { id: string; taxInclusiveTotal: string; payableTotal: string },
  parents: Awaited<ReturnType<typeof invoicesOfMarks>>,
  named: number,
): Promise<void> {
  const linked = await tx
    .select({ to: documentLinks.toDocumentId })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, credit.id),
        eq(documentLinks.type, "credits"),
      ),
    );
  const fresh = parents.filter((p) => !linked.some((l) => l.to === p.id));
  for (const parent of fresh) {
    const full = parent.taxInclusiveTotal === credit.taxInclusiveTotal;
    try {
      await createDocumentLink(tx, {
        orgId,
        fromDocumentId: credit.id,
        toDocumentId: parent.id,
        type: "credits",
        amount:
          named > 1 ? null : full ? parent.payableTotal : credit.payableTotal,
      });
    } catch (e) {
      if (!(e instanceof InvalidLinkError)) throw e;
    }
  }
}

/** A credit note stored before its invoice: link it now that the invoice is here. */
async function linkWaitingCredits(
  tx: Tx,
  orgId: string,
  row: InboundDocument,
  invoiceId: string,
): Promise<void> {
  const waiting = await tx
    .select({
      id: documents.id,
      taxInclusiveTotal: documents.taxInclusiveTotal,
      payableTotal: documents.payableTotal,
      marks: sql<
        string[]
      >`(${inboundDocuments.rawPayloadJson}::jsonb -> 'invoiceHeader' -> 'correlatedInvoices')`,
    })
    .from(inboundDocuments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboundDocuments.orgId),
        eq(documents.id, inboundDocuments.documentId),
      ),
    )
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, row.source),
        eq(documents.kind, "credit_note"),
        sql`jsonb_exists(${inboundDocuments.rawPayloadJson}::jsonb -> 'invoiceHeader' -> 'correlatedInvoices', ${row.externalRef ?? ""})`,
      ),
    );
  for (const credit of waiting) {
    const parents = await invoicesOfMarks(tx, orgId, row.source, credit.marks);
    if (parents.some((p) => p.id === invoiceId)) {
      await linkCredit(tx, orgId, credit, parents, new Set(credit.marks).size);
    }
  }
}

/**
 * Builds the sale as a document. Throws BuildError: totals_mismatch,
 * currency_not_eur, org_currency_not_eur, kept_back_exceeds_total,
 * period_closed, number_conflict, link_failed.
 */
export async function buildSaleDocument(
  db: Db,
  orgId: string,
  row: InboundDocument,
  invoice: ParsedInvoice,
  kind: SaleKind,
): Promise<{ documentId: string }> {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  if (
    kind === "credit_note" &&
    row.currency !== null &&
    row.currency.toUpperCase() !== "EUR"
  ) {
    throw new BuildError("currency_not_eur");
  }
  await assertEuroOrganisation(orgId);
  const contact = await clientContactFor(
    orgId,
    invoice.counterpart,
    row.counterpartyName,
  );
  const issueDate = invoice.invoiceHeader.issueDate;
  const input = saleDocumentInput({
    orgId,
    kind,
    row,
    invoice,
    contactId: contact.id,
    key: invoiceIdempotencyKey(
      orgId,
      row.source,
      row.externalRef ?? "",
      kind === "invoice" ? "mydata-invoice" : "mydata-credit-note",
    ),
    ...(kind === "invoice" ? { dueDate: plusDays(issueDate, DUE_DAYS) } : {}),
  });
  if (!input) throw new BuildError("kept_back_exceeds_total");
  const paid = kind === "invoice" && isPaidOnSpot(invoice);
  try {
    return await db.transaction(async (tx) => {
      const made = await createDocumentOnce(tx, input);
      if (made.created && paid && toCents(made.totals.payableTotal) > ZERO) {
        await recordPayment(tx, {
          orgId,
          direction: "in",
          paidOn: issueDate,
          amount: made.totals.payableTotal,
          currencyCode: "EUR",
          contactId: contact.id,
          allocations: [
            { documentId: made.id, amount: made.totals.payableTotal },
          ],
        });
      }
      if (kind === "credit_note" && made.created) {
        const marks = invoice.invoiceHeader.correlatedInvoices;
        await linkCredit(
          tx,
          orgId,
          {
            id: made.id,
            taxInclusiveTotal: made.totals.taxInclusiveTotal,
            payableTotal: made.totals.payableTotal,
          },
          await invoicesOfMarks(tx, orgId, row.source, marks),
          new Set(marks).size,
        );
      }
      const link =
        kind === "invoice" ? linkDocumentToInvoice : linkDocumentToCreditNote;
      const linked = await link(
        tx,
        orgId,
        row.id,
        made.id,
        INBOUND_DOCUMENT_LINK_METHOD.NEW,
        undefined,
        [kind],
      );
      if (linked !== "linked") throw new BuildError("link_failed");
      if (kind === "invoice") {
        await linkWaitingCredits(tx, orgId, row, made.id);
      }
      return { documentId: made.id };
    });
  } catch (e) {
    throw buildErrorOf(e);
  }
}
