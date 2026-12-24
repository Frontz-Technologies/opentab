import { and, eq, inArray, sql } from "drizzle-orm";
import {
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
  countryIntegrationSubmissions,
  creditNoteItems,
  creditNotes,
  invoiceItems,
  invoices,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { recordActivityInTx } from "@/lib/activities";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import {
  DocumentTotalError,
  blockWrongTotals,
  documentAmounts,
} from "./core/document-total";
import { computeIdempotencyKey } from "./core/idempotency";
import type { ImportedDocument } from "./core/runner";
import type { RowResult } from "./core/types";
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

export type CompleteResult = {
  // Existing documents that got lines or a VAT total, one activity each.
  completed: number;
  // Keys of documents left as they are: cancelled, external, reported to a
  // tax authority, or not the document the file describes.
  differing: string[];
};

const cents = (v: unknown) => Math.round(Number(v) * 100);

// Credit notes share the invoice columns used here, so one code path serves both.
const KINDS = {
  invoices: {
    header: invoices,
    items: invoiceItems,
    parent: invoiceItems.invoiceId,
    parentName: "invoiceId",
    group: groupRowsByInvoice as unknown as (rows: never[]) => Group[],
    submitted: countryIntegrationSubmissions.invoiceId,
    cancelled: INVOICE_STATUS.CANCELLED as number,
    entityType: ENTITY_TYPE.INVOICE,
    activityType: ACTIVITY_TYPE.INVOICE_UPDATED,
  },
  "credit-notes": {
    header: creditNotes as unknown as typeof invoices,
    items: creditNoteItems as unknown as typeof invoiceItems,
    parent:
      creditNoteItems.creditNoteId as unknown as typeof invoiceItems.invoiceId,
    parentName: "creditNoteId",
    group: groupRowsByCreditNote as unknown as (rows: never[]) => Group[],
    submitted: countryIntegrationSubmissions.creditNoteId,
    cancelled: CREDIT_NOTE_STATUS.CANCELLED as number,
    entityType: ENTITY_TYPE.CREDIT_NOTE,
    activityType: ACTIVITY_TYPE.CREDIT_NOTE_UPDATED,
  },
} as const;

export type DocumentKind = keyof typeof KINDS;

/**
 * The one document the rows of an idempotency key become: its header and the
 * lines saved under it. The total check and `completeDocuments` both read the
 * rows through this, so what is checked is what is written.
 */
export function documentToWrite(
  kind: DocumentKind,
  rows: Record<string, unknown>[],
): Group | undefined {
  return KINDS[kind].group(rows as never[])[0];
}

type Saved = {
  id: string;
  taxAmount: string;
  subtotal: string;
  total: string;
  contactId: string;
  issueDate: string;
  currencyCode: string;
};

// Whether a saved header is the document the file describes.
const matchesFile = (saved: Saved, file: Record<string, unknown>) =>
  cents(saved.total) === cents(file.total) &&
  saved.contactId === file.__contactId &&
  saved.issueDate === file.issueDate &&
  saved.currencyCode === (file.currencyCode ?? saved.currencyCode);

function lineRowsOf(
  parentName: string,
  id: string,
  lines: Line[],
  total: string,
  currency: string,
) {
  const doc = documentAmounts(lines, total, currency);
  if (!doc.matches) throw new DocumentTotalError();
  const amounts = doc.lines;
  return lines.map((line, sortOrder) => ({
    [parentName]: id,
    sortOrder,
    name: line.itemName,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    unit: line.unit ?? null,
    taxCategory: "standard",
    taxRate: line.taxRate,
    taxAmount: amounts[sortOrder].taxAmount,
    lineTotal: amounts[sortOrder].lineTotal,
  }));
}

type Repairs = {
  linesAdded: Map<string, number>;
  newTax: Map<string, string>;
  landed: Set<string>;
};

// Stamps each completed header, sets its VAT, and records one activity per
// repair. A document the batch has just created gets no activity.
async function saveRepairs(
  db: Db,
  kind: DocumentKind,
  orgId: string,
  userId: string | null | undefined,
  touched: Saved[],
  { linesAdded, newTax, landed }: Repairs,
): Promise<void> {
  const { header, entityType, activityType } = KINDS[kind];
  for (const h of touched) {
    const tax = newTax.get(h.id);
    const fresh = landed.has(h.id);
    const [now] = await db
      .update(header)
      .set({
        updatedAt: sql`now()`,
        ...(tax && {
          taxAmount: tax,
          subtotal: sql`${header.total}::numeric - ${tax}::numeric`,
        }),
      })
      .where(and(eq(header.id, h.id), eq(header.orgId, orgId)))
      .returning({ taxAmount: header.taxAmount, subtotal: header.subtotal });
    if (fresh) continue;
    await recordActivityInTx(db, {
      orgId,
      entityType,
      entityId: h.id,
      userId: userId ?? null,
      type: activityType,
      payload: {
        source: "import",
        linesAdded: linesAdded.get(h.id) ?? 0,
        oldTaxAmount: h.taxAmount,
        newTaxAmount: now.taxAmount,
        oldSubtotal: h.subtotal,
        newSubtotal: now.subtotal,
      },
    });
  }
}

/**
 * Completes the invoices or credit notes of one import batch on the batch's
 * transaction: lines for a header that has none, and the VAT total for a header
 * that has lines with VAT but a total of 0. A header that is complete is not
 * touched, so importing the same file again changes nothing else. Each document
 * it completes gets a new `updatedAt` and an activity with the old and new VAT
 * and net, whatever its status.
 *
 * A document that is cancelled, external or reported to a tax authority is
 * never completed. A header without lines is completed only when its contact,
 * issue date, currency and total are those of the file; otherwise it is a
 * different document under the same number. Both come back in `differing`.
 * Sent and paid documents are completed: total and balance do not change.
 * Documents the batch has just created (`landedIds`) get their lines and VAT
 * the same way, but are not counted and have no activity: they are not repairs.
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
  userId: string | null | undefined,
  docs: ImportedDocument<Record<string, unknown>>[],
  landedIds: string[],
): Promise<CompleteResult> {
  const none: CompleteResult = { completed: 0, differing: [] };
  if (docs.length === 0) return none;
  const { header, items, parent, parentName, submitted, cancelled } =
    KINDS[kind];
  const importer = getImporter(kind);
  const keyOf = (g: Group) =>
    computeIdempotencyKey(importer.idempotencyKeyParts(g.header, orgId));

  const found = await db
    .select({
      id: header.id,
      key: header.importIdempotencyKey,
      taxAmount: header.taxAmount,
      subtotal: header.subtotal,
      total: header.total,
      status: header.status,
      origin: header.origin,
      contactId: header.contactId,
      issueDate: header.issueDate,
      currencyCode: header.currencyCode,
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
  if (found.length === 0) return none;

  const ids = found.map((h) => h.id);
  const withLines = new Set(
    (
      await db.select({ id: parent }).from(items).where(inArray(parent, ids))
    ).map((r) => r.id),
  );
  const byKey = new Map(found.map((h) => [h.key, h]));
  const reported = new Set(
    (
      await db
        .select({ id: submitted })
        .from(countryIntegrationSubmissions)
        .where(inArray(submitted, ids))
    ).map((r) => r.id),
  );
  const locked = (h: (typeof found)[number]) =>
    h.status === cancelled || h.origin === "external" || reported.has(h.id);
  const landed = new Set(landedIds);

  // One decision per document, from the first group of its rows: documents
  // created by this run are the file's own; an existing one must be open and
  // be the document the file describes.
  const differing: string[] = [];
  const keyById = new Map<string, string>();
  const mayChange = new Set<string>();
  const linesAdded = new Map<string, number>();
  const lineRows: Record<string, unknown>[] = [];
  for (const doc of docs) {
    const g = documentToWrite(kind, doc.rows as Record<string, unknown>[]);
    const saved = g && byKey.get(keyOf(g));
    if (!saved) continue;
    keyById.set(saved.id, doc.idempotencyKey);
    const open = !locked(saved) && matchesFile(saved, g.header);
    if (landed.has(saved.id) || open) mayChange.add(saved.id);
    if (withLines.has(saved.id)) continue;
    if (!mayChange.has(saved.id)) {
      differing.push(doc.idempotencyKey);
      continue;
    }
    linesAdded.set(saved.id, g.lines.length);
    lineRows.push(
      ...lineRowsOf(
        parentName,
        saved.id,
        g.lines,
        String(g.header.total),
        saved.currencyCode,
      ),
    );
  }
  if (lineRows.length > 0) await db.insert(items).values(lineRows as never);

  // Headers at 0 take the VAT of their lines; the file carries only a total,
  // so the net is that total less the VAT.
  const unset = found.filter((h) => Number(h.taxAmount) === 0).map((h) => h.id);
  const taxes = unset.length
    ? await db
        .select({ id: parent, tax: sql<string>`sum(${items.taxAmount})` })
        .from(items)
        .where(inArray(parent, unset))
        .groupBy(parent)
    : [];
  const newTax = new Map<string, string>();
  for (const { id, tax } of taxes) {
    if (Number(tax) === 0) continue;
    if (mayChange.has(id)) newTax.set(id, tax);
    else differing.push(keyById.get(id)!);
  }

  const touched = found.filter((h) => linesAdded.has(h.id) || newTax.has(h.id));
  await saveRepairs(db, kind, orgId, userId, touched, {
    linesAdded,
    newTax,
    landed,
  });
  return {
    completed: touched.filter((h) => !landed.has(h.id)).length,
    differing,
  };
}

/**
 * Refuses the documents of an import whose lines do not add up to the file's
 * total (see `blockWrongTotals`). A document already saved with lines is the
 * books' own: it is not checked again, so an old file imports again without
 * errors. Needs the rows' currency, so it runs after the rates.
 */
export async function blockWrongDocumentTotals(
  db: Db,
  kind: DocumentKind,
  orgId: string,
  rows: RowResult<Record<string, unknown>>[],
  fileRows: Record<string, string>[],
  differsText: (fileTotal: string, linesTotal: string) => string,
): Promise<RowResult<Record<string, unknown>>[]> {
  const { header, items, parent } = KINDS[kind];
  const keys = [
    ...new Set(
      rows.flatMap((r) => (r.kind === "blocked" ? [] : [r.idempotencyKey])),
    ),
  ];
  const complete = keys.length
    ? await db
        .selectDistinct({ key: header.importIdempotencyKey })
        .from(header)
        .innerJoin(items, eq(parent, header.id))
        .where(
          and(
            eq(header.orgId, orgId),
            inArray(header.importIdempotencyKey, keys),
          ),
        )
    : [];
  return blockWrongTotals(
    rows,
    fileRows,
    new Set(complete.map((c) => c.key as string)),
    (members) => documentToWrite(kind, members),
    differsText,
  );
}
