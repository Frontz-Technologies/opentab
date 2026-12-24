import { z } from "zod";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { allowedActionsFor, type Kind } from "@/lib/books";
import { sanitizeUntrusted } from "@/lib/security";
import { isoDate, nullableText } from "../output";
import { notFound } from "./errors";

const TOTALS =
  "lineNetTotal vatTotal taxInclusiveTotal withholdingTotal otherTaxTotal payableTotal paidTotal".split(
    " ",
  ) as (keyof Row)[];

export const summary = z.object({
  id: z.uuid(),
  kind: z.string(),
  status: z.string(),
  number: nullableText,
  contactId: z.uuid().nullable(),
  contactName: nullableText,
  counterpartyName: nullableText,
  issueDate: z.string(),
  dueDate: nullableText,
  currencyCode: z.string(),
  totals: z.record(z.string(), z.string()),
  deletedAt: isoDate.nullable(),
  allowedActions: z.array(z.string()),
});
export const detail = summary.extend({
  validUntil: nullableText,
  exchangeRate: z.string(),
  pricesIncludeTax: z.boolean(),
  amountsMode: z.string(),
  notes: nullableText,
  terms: nullableText,
  internalNotes: nullableText,
  reason: nullableText,
  reasonNote: nullableText,
  /** Facts to tell the user, as words: credit_amount_unknown (a credit link with no stored amount). */
  notices: z.array(z.string()),
  lines: z.array(
    z.object({
      id: z.uuid(),
      position: z.number().int(),
      name: z.string(),
      description: nullableText,
      productId: z.uuid().nullable(),
      unitCode: nullableText,
      quantity: z.string(),
      unitPrice: z.string(),
      netAmount: z.string(),
      taxes: z.array(
        z.object({
          taxType: z.string(),
          categoryCode: nullableText,
          rate: nullableText,
          amount: z.string(),
        }),
      ),
    }),
  ),
});

export type Row = typeof documents.$inferSelect;

/** The stored row of this kind in the caller's organisation; another kind's id is not found. */
export async function rowOf(db: Db, orgId: string, id: string, kind: Kind) {
  const [doc] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, id),
        eq(documents.kind, kind),
      ),
    );
  if (!doc) throw notFound();
  return doc;
}

export const joinContact = and(
  eq(contacts.orgId, documents.orgId),
  eq(contacts.id, documents.contactId),
);
const clean = (s: string | null) => (s && sanitizeUntrusted(s, 255)) || null;

export async function summaryOf(db: Db, doc: Row, contactName: string | null) {
  return {
    ...doc,
    contactName: clean(contactName),
    counterpartyName: clean(doc.counterpartyName),
    totals: Object.fromEntries(TOTALS.map((k) => [k, doc[k] as string])),
    deletedAt: doc.deletedAt?.toISOString() ?? null,
    allowedActions: await allowedActionsFor(db, doc),
  };
}

/** One document with lines, tax rows and allowed actions: the answer of get, create, update and every act. */
export async function viewOf(db: Db, orgId: string, id: string, kind: Kind) {
  const [found] = await db
    .select({ doc: documents, name: contacts.displayName })
    .from(documents)
    .leftJoin(contacts, joinContact)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, id),
        eq(documents.kind, kind),
      ),
    );
  if (!found) throw notFound();
  const of = (t: typeof documentLines | typeof documentLineTaxes) =>
    and(eq(t.orgId, orgId), eq(t.documentId, id));
  const lines = await db
    .select()
    .from(documentLines)
    .where(of(documentLines))
    .orderBy(asc(documentLines.position));
  const taxes = await db
    .select()
    .from(documentLineTaxes)
    .where(of(documentLineTaxes));
  const [open] = await db
    .select({ id: documentLinks.id })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, id),
        eq(documentLinks.type, "credits"),
        isNull(documentLinks.amount),
      ),
    )
    .limit(1);
  return {
    ...(await summaryOf(db, found.doc, found.name)),
    notices: open ? ["credit_amount_unknown"] : [],
    lines: lines.map((l) => ({
      ...l,
      taxes: taxes.filter((t) => t.lineId === l.id),
    })),
  };
}
