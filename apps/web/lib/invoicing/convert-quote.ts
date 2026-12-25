import { and, asc, eq, inArray } from "drizzle-orm";
import { products, quoteItems, quotes, QUOTE_STATUS } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createSale } from "@/lib/books";
import { toDocumentLines } from "./sale-lines";

export type ConvertQuoteResult =
  | { ok: true; invoiceId: string }
  | { ok: false; error: "not_found" | "not_accepted" };

/**
 * An accepted quote becomes a draft invoice in the `document` tables. The
 * invoice and the quote's new status are written in one transaction under the
 * quote's lock, so a second click (or a second tab) gets the first invoice.
 * An exempt line keeps no reason: the person adds it before the invoice is
 * issued.
 */
export function convertQuoteToSale(
  db: Db,
  input: { orgId: string; quoteId: string; issueDate: string },
): Promise<ConvertQuoteResult> {
  const { orgId, quoteId } = input;
  return db.transaction(async (tx): Promise<ConvertQuoteResult> => {
    const [quote] = await tx
      .select()
      .from(quotes)
      .where(and(eq(quotes.id, quoteId), eq(quotes.orgId, orgId)))
      .for("update");
    if (!quote) return { ok: false, error: "not_found" };
    if (quote.invoiceId) return { ok: true, invoiceId: quote.invoiceId };
    if (quote.status !== QUOTE_STATUS.ACCEPTED) {
      return { ok: false, error: "not_accepted" };
    }
    const items = await tx
      .select()
      .from(quoteItems)
      .where(eq(quoteItems.quoteId, quoteId))
      .orderBy(asc(quoteItems.sortOrder));
    // A quote item names its product without a foreign key: a deleted product leaves the line as it is.
    const ids = items.flatMap((i) => (i.productId ? [i.productId] : []));
    const alive = new Set(
      ids.length
        ? (
            await tx
              .select({ id: products.id })
              .from(products)
              .where(and(eq(products.orgId, orgId), inArray(products.id, ids)))
          ).map((p) => p.id)
        : [],
    );
    const made = await createSale(tx, {
      issue: false,
      document: {
        orgId,
        kind: "invoice",
        origin: "manual",
        contactId: quote.contactId,
        issueDate: input.issueDate,
        currencyCode: quote.currencyCode,
        exchangeRate: quote.exchangeRate,
        pricesIncludeTax: quote.usesInclusiveTax,
        notes: quote.notes,
        terms: quote.terms,
        content: {
          mode: "computed",
          lines: toDocumentLines(
            items.map((i) => ({
              ...i,
              productId:
                i.productId && alive.has(i.productId) ? i.productId : null,
            })),
          ),
        },
      },
    });
    await tx
      .update(quotes)
      .set({
        status: QUOTE_STATUS.CONVERTED,
        invoiceId: made.id,
        updatedAt: new Date(),
      })
      .where(and(eq(quotes.id, quoteId), eq(quotes.orgId, orgId)));
    return { ok: true, invoiceId: made.id };
  });
}
