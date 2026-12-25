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
 * Adds the lines and the VAT total of the invoices or credit notes this batch
 * has just created (`landedIds`), on the batch's transaction. The runner saves
 * headers only: the dedup on a shared key swallows later rows of a document,
 * so its lines come from the whole group. A document that was saved before is
 * not touched.
 *
 * Header `tax_amount` is the sum of the line taxes, and the file carries only a
 * total, so the net is that total less the VAT.
 */
async function addLines(
  db: Db,
  kind: DocumentKind,
  orgId: string,
  docs: ImportedDocument<Record<string, unknown>>[],
  landedIds: string[],
): Promise<void> {
  if (landedIds.length === 0) return;
  const { header, items, parent, parentName, group } = KINDS[kind];
  const importer = getImporter(kind);
  const keyOf = (g: Group) =>
    computeIdempotencyKey(importer.idempotencyKeyParts(g.header, orgId));

  const landed = await db
    .select({ id: header.id, key: header.importIdempotencyKey })
    .from(header)
    .where(and(eq(header.orgId, orgId), inArray(header.id, landedIds)));
  const idByKey = new Map(landed.map((h) => [h.key, h.id]));

  const lineRows: Record<string, unknown>[] = [];
  for (const doc of docs) {
    for (const g of group(doc.rows as never[])) {
      const id = idByKey.get(keyOf(g));
      if (!id) continue;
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
  if (lineRows.length === 0) return;
  await db.insert(items).values(lineRows as never);

  const taxes = await db
    .select({ id: parent, tax: sql<string>`sum(${items.taxAmount})` })
    .from(items)
    .where(inArray(parent, landedIds))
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

/** The `addChildren` hook of a document import, for one kind and organisation. */
export const completeDocuments =
  (kind: DocumentKind, orgId: string) =>
  (db: Db, docs: ImportedDocument<Record<string, unknown>>[], ids: string[]) =>
    addLines(db, kind, orgId, docs, ids);
