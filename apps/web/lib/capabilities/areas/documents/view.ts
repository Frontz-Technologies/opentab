import { z } from "zod";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { allowedActionsFor, balanceOf, type Kind } from "@/lib/books";
import { sanitizeUntrusted } from "@/lib/security";
import { isoDate, nullableText } from "../output";
import { notFound } from "./errors";
import { extras, extrasOf } from "./extras";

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
  ...extras.shape,
  typeCode: nullableText,
  issuer: z.string(),
  origin: z.string(),
  seriesId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
  counterpartyTaxId: nullableText,
  counterpartyCountry: nullableText,
  validUntil: nullableText,
  exchangeRate: z.string(),
  pricesIncludeTax: z.boolean(),
  amountsMode: z.string(),
  notes: nullableText,
  terms: nullableText,
  internalNotes: nullableText,
  reason: nullableText,
  reasonNote: nullableText,
  sentAt: isoDate.nullable(),
  issuedAt: isoDate.nullable(),
  voidedAt: isoDate.nullable(),
  voidReason: nullableText,
  /** Facts to tell the user, as words: credit_amount_unknown (a credit link with no stored amount). */
  notices: z.array(z.string()),
  /** One page of the lines (see `lineCount` for how many there are). */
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
          baseAmount: z.string(),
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

const joinContact = and(
  eq(contacts.orgId, documents.orgId),
  eq(contacts.id, documents.contactId),
);
const clean = (s: string | null) => (s && sanitizeUntrusted(s, 255)) || null;
const iso = (d: Date | null) => d?.toISOString() ?? null;

/** The header of a stored row as `summary` and `detail` show it. */
export function summaryOf(
  doc: Row,
  contactName: string | null,
  balance: ReturnType<typeof balanceOf>,
  allowedActions: string[],
) {
  return {
    ...doc,
    contactName: clean(contactName),
    counterpartyName: clean(doc.counterpartyName),
    totals: Object.fromEntries(TOTAL_KEYS.map((k) => [k, doc[k]])) as Totals,
    openBalance: balance?.openBalance ?? null,
    paymentState: balance?.paymentState ?? null,
    deletedAt: iso(doc.deletedAt),
    allowedActions,
  };
}

/** Which lines to return; no limit returns all of them. */
export type LinePage = { offset?: number; limit?: number };

export async function viewOf(
  db: Db,
  orgId: string,
  id: string,
  kind: Kind,
  page: LinePage = {},
) {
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
  const { doc } = found;
  const { credited, ...more } = await extrasOf(db, orgId, doc);
  const lines = await db
    .select()
    .from(documentLines)
    .where(
      and(eq(documentLines.orgId, orgId), eq(documentLines.documentId, id)),
    )
    .orderBy(asc(documentLines.position))
    .limit(page.limit ?? more.lineCount)
    .offset(page.offset ?? 0);
  const taxes = lines.length
    ? await db
        .select()
        .from(documentLineTaxes)
        .where(
          and(
            eq(documentLineTaxes.orgId, orgId),
            eq(documentLineTaxes.documentId, id),
            inArray(
              documentLineTaxes.lineId,
              lines.map((l) => l.id),
            ),
          ),
        )
    : [];
  return {
    ...summaryOf(
      doc,
      found.name,
      balanceOf(doc, credited),
      await allowedActionsFor(db, doc),
    ),
    ...more,
    sentAt: iso(doc.sentAt),
    issuedAt: iso(doc.issuedAt),
    voidedAt: iso(doc.voidedAt),
    notices: more.links.some(
      (l) =>
        l.type === "credits" && l.direction === "from" && l.amount === null,
    )
      ? ["credit_amount_unknown"]
      : [],
    lines: lines.map((l) => ({
      ...l,
      taxes: taxes.filter((t) => t.lineId === l.id),
    })),
  };
}
