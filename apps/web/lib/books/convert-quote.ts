import { and, eq } from "drizzle-orm";
import { documentLinks, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { applyTransition } from "./actions";
import { createSale } from "./create-sale";
import { DocumentNotFoundError, ReplayedDocumentError } from "./errors";
import { createDocumentLink } from "./links";
import { lockDocument, requireAction } from "./state";
import { storedContent } from "./read";
import { assertVersion } from "./version";

/** The invoice a quote was already converted into, deleted or not. */
async function invoiceOfQuote(
  db: Db,
  orgId: string,
  quoteId: string,
): Promise<{ id: string; deletedAt: Date | null } | undefined> {
  const [row] = await db
    .select({ id: documents.id, deletedAt: documents.deletedAt })
    .from(documentLinks)
    .innerJoin(documents, eq(documents.id, documentLinks.fromDocumentId))
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.toDocumentId, quoteId),
        eq(documentLinks.type, "converted_from"),
        eq(documents.kind, "invoice"),
        eq(documents.orgId, orgId),
      ),
    )
    .limit(1);
  return row;
}

/**
 * One draft invoice per quote, under the quote's lock. A second call answers
 * the first invoice; a deleted one is reported, never replaced.
 */
export async function convertQuote(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    issueDate: string;
    version?: string;
    now?: Date;
  },
): Promise<{ invoiceId: string; created: boolean }> {
  const { orgId, documentId } = input;
  return db.transaction(async (tx) => {
    const quote = await lockDocument(tx, orgId, documentId);
    if (quote.kind !== "quote") throw new DocumentNotFoundError();
    const made = await invoiceOfQuote(tx, orgId, documentId);
    if (made?.deletedAt) throw new ReplayedDocumentError(made.id, "deleted");
    if (made) return { invoiceId: made.id, created: false };
    assertVersion(quote, input.version);
    await requireAction(tx, quote, "convert");
    const sale = await createSale(tx, {
      issue: false,
      document: {
        orgId,
        kind: "invoice",
        origin: "manual",
        contactId: quote.contactId,
        issueDate: input.issueDate,
        currencyCode: quote.currencyCode,
        exchangeRate: quote.exchangeRate,
        pricesIncludeTax: quote.pricesIncludeTax,
        notes: quote.notes,
        terms: quote.terms,
        content: await storedContent(tx, orgId, documentId, "computed"),
      },
    });
    await createDocumentLink(tx, {
      orgId,
      fromDocumentId: sale.id,
      toDocumentId: documentId,
      type: "converted_from",
    });
    await applyTransition(tx, {
      orgId,
      documentId,
      action: "convert",
      now: input.now,
    });
    return { invoiceId: sale.id, created: true };
  });
}
