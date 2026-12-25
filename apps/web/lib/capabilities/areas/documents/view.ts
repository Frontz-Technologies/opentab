import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { allowedActionsFor, type balanceOf, type Kind } from "@/lib/books";
import { isoDate, nullableText } from "../output";
import { notFound } from "./errors";

/** The amounts of a document, by name: a misspelt one fails in tsc. */
const TOTAL_KEYS = [
  "lineNetTotal",
  "taxExclusiveTotal",
  "vatTotal",
  "taxInclusiveTotal",
  "withholdingTotal",
  "otherTaxTotal",
  "payableTotal",
  "paidTotal",
] as const;
type Totals = Record<(typeof TOTAL_KEYS)[number], string>;

export const summary = z.object({
  id: z.uuid(),
  kind: z.string(),
  status: z.string(),
  number: nullableText,
  contactId: z.uuid().nullable(),
  // The contact's name today; it changes when the contact is renamed.
  contactName: nullableText,
  // The name the document was issued to; frozen once issued, null on a draft.
  counterpartyName: nullableText,
  issueDate: z.string(),
  dueDate: nullableText,
  currencyCode: z.string(),
  totals: z.object(
    Object.fromEntries(TOTAL_KEYS.map((k) => [k, z.string()])) as {
      [K in keyof Totals]: z.ZodString;
    },
  ),
  /** Null where none applies: a draft, a void or deleted document, a credit note, a quote. */
  openBalance: nullableText,
  paymentState: z
    .enum(["paid", "credited", "nothing_due", "partly_paid", "unpaid"])
    .nullable(),
  deletedAt: isoDate.nullable(),
  allowedActions: z.array(z.string()),
});
export const detail = summary.extend({
  exchangeRate: z.string(),
  pricesIncludeTax: z.boolean(),
  notes: nullableText,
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
          exemptionReasonCode: nullableText,
          exemptionReasonText: nullableText,
          amount: z.string(),
        }),
      ),
    }),
  ),
});

export type Row = typeof documents.$inferSelect;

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

const joinContact = and(
  eq(contacts.orgId, documents.orgId),
  eq(contacts.id, documents.contactId),
);
const iso = (d: Date | null) => d?.toISOString() ?? null;

export function summaryOf(
  doc: Row,
  contactName: string | null,
  balance: ReturnType<typeof balanceOf>,
  allowedActions: string[],
) {
  return {
    ...doc,
    contactName,
    totals: Object.fromEntries(TOTAL_KEYS.map((k) => [k, doc[k]])) as Totals,
    openBalance: balance?.openBalance ?? null,
    paymentState: balance?.paymentState ?? null,
    deletedAt: iso(doc.deletedAt),
    allowedActions,
  };
}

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
  return {
    ...summaryOf(
      found.doc,
      found.name,
      null,
      await allowedActionsFor(db, found.doc),
    ),
    lines: lines.map((l) => ({
      ...l,
      taxes: taxes.filter((t) => t.lineId === l.id),
    })),
  };
}
