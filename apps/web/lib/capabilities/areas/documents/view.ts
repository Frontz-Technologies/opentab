import { z } from "zod";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  allowedActionsFor,
  balanceOf,
  frozenCounterparty,
  type Kind,
} from "@/lib/books";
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
const address = z.record(z.string(), z.string());
export const detail = summary.extend({
  ...extras.shape,
  typeCode: nullableText,
  issuer: z.string(),
  origin: z.string(),
  seriesId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
  counterpartyTaxId: nullableText,
  counterpartyCountry: nullableText,
  /** The address copied from the contact when the document was issued; null on a draft. */
  counterpartyDetails: address.nullable(),
  /** On a draft: what issuing it now would take from the contact, and the contact's e-mail. */
  contactPreview: z
    .object({
      email: nullableText,
      counterpartyName: nullableText,
      counterpartyTaxId: nullableText,
      counterpartyCountry: nullableText,
      counterpartyDetails: address.nullable(),
    })
    .nullable(),
  /** The part of the payable total that issued credits take off. */
  credited: z.string(),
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

const asAddress = (v: unknown) => (v ?? null) as Record<string, string> | null;

/** What issuing a draft now would take from its contact, beside the contact's e-mail. */
async function previewOf(
  db: Db,
  orgId: string,
  doc: Row,
  email: string | null,
) {
  const f = await frozenCounterparty(db, orgId, doc);
  return {
    email,
    counterpartyName: f.counterpartyName ?? null,
    counterpartyTaxId: f.counterpartyTaxId ?? null,
    counterpartyCountry: f.counterpartyCountry ?? null,
    counterpartyDetails: asAddress(f.counterpartyDetails),
  };
}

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
    .select({
      doc: documents,
      name: contacts.displayName,
      email: contacts.email,
    })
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
    .orderBy(asc(documentLines.position));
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
    credited,
    counterpartyDetails: asAddress(doc.counterpartyDetails),
    contactPreview:
      doc.status === "draft" && doc.contactId
        ? await previewOf(db, orgId, doc, found.email)
        : null,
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
