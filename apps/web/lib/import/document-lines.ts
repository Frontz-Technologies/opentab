import { and, eq, inArray, sql } from "drizzle-orm";
import {
  creditNoteItems,
  creditNotes,
  invoiceItems,
  invoices,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import { computeIdempotencyKey } from "./core/idempotency";
import type { ImportedDocument } from "./core/runner";
import { getImporter } from "./importers";
import { groupRowsByCreditNote } from "./importers/credit-notes";
import { groupRowsByInvoice } from "./importers/invoices";

type Line = {
  itemName: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  unit?: string | null;
};
type Group = { header: Record<string, unknown>; lines: Line[] };

// Credit notes share the invoice columns used here, so one code path serves both.
const KINDS = {
  invoices: {
    header: invoices,
    items: invoiceItems,
    parent: invoiceItems.invoiceId,
    parentName: "invoiceId",
    group: groupRowsByInvoice as unknown as (rows: never[]) => Group[],
  },
  "credit-notes": {
    header: creditNotes as unknown as typeof invoices,
    items: creditNoteItems as unknown as typeof invoiceItems,
    parent:
      creditNoteItems.creditNoteId as unknown as typeof invoiceItems.invoiceId,
    parentName: "creditNoteId",
    group: groupRowsByCreditNote as unknown as (rows: never[]) => Group[],
  },
} as const;

export type DocumentKind = keyof typeof KINDS;

/**
 * Completes the invoices or credit notes of one import batch on the batch's
 * transaction: lines for a header that has none, and the VAT total for a header
 * that has lines with VAT but a total of 0. A header that is complete is not
 * touched, so importing the same file again changes nothing else.
 *
 * The header rows are locked first: two imports of the same file at the same
 * moment wait for each other, and the second finds the lines the first wrote.
 * Header `tax_amount` is derived from the lines everywhere in the app, so a
 * header at 0 with VAT on its lines is always a leftover of an import that
 * stopped, never a real 0.
 */
export async function completeDocuments(
  db: Db,
  kind: DocumentKind,
  orgId: string,
  docs: ImportedDocument<Record<string, unknown>>[],
): Promise<void> {
  if (docs.length === 0) return;
  const { header, items, parent, parentName, group } = KINDS[kind];
  const importer = getImporter(kind);
  const keyOf = (g: Group) =>
    computeIdempotencyKey(importer.idempotencyKeyParts(g.header, orgId));

  const found = await db
    .select({
      id: header.id,
      key: header.importIdempotencyKey,
      taxAmount: header.taxAmount,
    })
    .from(header)
    .where(
      and(
        eq(header.orgId, orgId),
        inArray(
          header.importIdempotencyKey,
          docs.map((d) => d.idempotencyKey),
        ),
      ),
    )
    .orderBy(header.importIdempotencyKey)
    .for("update");
  if (found.length === 0) return;

  const ids = found.map((h) => h.id);
  const withLines = new Set(
    (
      await db.select({ id: parent }).from(items).where(inArray(parent, ids))
    ).map((r) => r.id),
  );
  const idByKey = new Map(found.map((h) => [h.key, h.id]));

  const lineRows: Record<string, unknown>[] = [];
  for (const doc of docs) {
    for (const g of group(doc.rows as never[])) {
      const id = idByKey.get(keyOf(g));
      if (!id || withLines.has(id)) continue;
      g.lines.forEach((line, sortOrder) => {
        const totals = calculateLineTotal({
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          taxRate: line.taxRate,
          usesInclusiveTax: false,
        });
        lineRows.push({
          [parentName]: id,
          sortOrder,
          name: line.itemName,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          unit: line.unit ?? null,
          taxCategory: "standard",
          taxRate: line.taxRate,
          taxAmount: totals.taxAmount,
          lineTotal: totals.lineTotal,
        });
      });
    }
  }
  if (lineRows.length > 0) await db.insert(items).values(lineRows as never);

  // Headers at 0 take the VAT of their lines; the file carries only a total,
  // so the net is that total less the VAT.
  const unset = found.filter((h) => Number(h.taxAmount) === 0).map((h) => h.id);
  if (unset.length === 0) return;
  const taxes = await db
    .select({ id: parent, tax: sql<string>`sum(${items.taxAmount})` })
    .from(items)
    .where(inArray(parent, unset))
    .groupBy(parent);
  for (const { id, tax } of taxes) {
    if (Number(tax) === 0) continue;
    await db
      .update(header)
      .set({
        taxAmount: tax,
        subtotal: sql`${header.total}::numeric - ${tax}::numeric`,
      })
      .where(and(eq(header.id, id), eq(header.orgId, orgId)));
  }
}
