import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  allowedActionsFor,
  Money,
  balanceOf,
  counterpartyPreview,
  hasSupplier,
  sumAmounts,
  versionOf,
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
  exchangeRate: z.string(),
  issuer: z.string(),
  sentAt: isoDate.nullable(),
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
/** A list row: the summary and the word for the state of the copy at the tax authority (null when none was sent). */
export const searchItem = summary.extend({ copyStatus: nullableText });
const address = z.record(z.string(), z.string());
export const detail = summary.extend({
  ...extras.shape,
  /** Send it back as `version` on an update: another write since then is refused. */
  version: z.string(),
  typeCode: nullableText,
  origin: z.string(),
  seriesId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
  counterpartyTaxId: nullableText,
  counterpartyCountry: nullableText,
  /** The address copied from the contact when the document was issued; null on a draft. */
  counterpartyDetails: address.nullable(),
  /** The contact's e-mail today, on every document with a contact. */
  contactEmail: nullableText,
  /**
   * What the contact adds to the values the document states: on a draft, what
   * issuing it now would take; on a booked bill, what it shows today. Null on
   * an issued sale, which keeps its own.
   */
  contactPreview: z
    .object({
      counterpartyTaxId: nullableText,
      counterpartyCountry: nullableText,
      counterpartyDetails: address.nullable(),
    })
    .nullable(),
  /** The part of the payable total that issued credits take off. */
  credited: z.string(),
  validUntil: nullableText,
  pricesIncludeTax: z.boolean(),
  amountsMode: z.string(),
  /** A bill: the day of its one whole payment; null while it is unpaid, partly paid, has several payments or shares one with other documents. */
  paidOn: z.string().nullable(),
  notes: nullableText,
  terms: nullableText,
  internalNotes: nullableText,
  reason: nullableText,
  reasonNote: nullableText,
  issuedAt: isoDate.nullable(),
  voidedAt: isoDate.nullable(),
  voidReason: nullableText,
  /**
   * Facts to tell the user, as words: credit_amount_unknown (a credit link with
   * no stored amount), credit_partly_unlinked (the links take less than the
   * credit note's total), counterparty_tax_id_missing (a sale that is or would be
   * issued with no client tax ID; the document is not blocked),
   * valid_at_tax_authority (a void document whose copy at an integration is
   * still confirmed, or its cancel is running or was lost),
   * maybe_valid_at_tax_authority (a void document whose send got no clear answer).
   */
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

const TAX_ID_KINDS: readonly string[] = [
  "invoice",
  "credit_note",
  "debit_note",
  "proforma",
];

type CopyState = { integration: string; status: string; unclear: boolean };

/** What an integration may still hold of a void document; its newest attempt decides. */
function voidNotices(copies: CopyState[]): string[] {
  const newest = new Map<string, CopyState>();
  for (const c of copies)
    if (!newest.has(c.integration)) newest.set(c.integration, c);
  const states = [...newest.values()];
  const notices: string[] = [];
  if (states.some((c) => c.status === "confirmed" || c.status === "cancelling"))
    notices.push("valid_at_tax_authority");
  if (states.some((c) => c.unclear && c.status !== "cancelling"))
    notices.push("maybe_valid_at_tax_authority");
  return notices;
}

/** Facts to tell the user: a draft looks at what issuing would freeze, an issued document at what it froze. */
function noticesOf(
  doc: Row,
  links: { type: string; direction: string; amount: string | null }[],
  preview: { counterpartyTaxId: string | null } | null,
  copies: CopyState[],
): string[] {
  const credits = links.filter(
    (l) => l.type === "credits" && l.direction === "from",
  );
  const notices: string[] = [];
  if (credits.some((l) => l.amount === null)) {
    notices.push("credit_amount_unknown");
  } else if (
    credits.length > 0 &&
    new Money(doc.payableTotal).gt(sumAmounts(credits.map((l) => l.amount!)))
  ) {
    notices.push("credit_partly_unlinked");
  }
  const taxId =
    doc.status === "draft" ? preview?.counterpartyTaxId : doc.counterpartyTaxId;
  const open = doc.status === "draft" || doc.status === "issued";
  if (open && TAX_ID_KINDS.includes(doc.kind) && !taxId) {
    notices.push("counterparty_tax_id_missing");
  }
  if (doc.kind === "bill" && !hasSupplier(doc))
    notices.push("supplier_missing");
  if (doc.status === "void") notices.push(...voidNotices(copies));
  return notices;
}

/** The day a bill was paid in full by one payment, else null. */
function paidOnOf(
  doc: Row,
  payments: {
    paidOn: string;
    amount: string;
    paymentAmount: string;
    voidedAt: string | null;
  }[],
  open: string | undefined,
): string | null {
  const live = payments.filter((p) => !p.voidedAt);
  if (doc.kind !== "bill" || live.length !== 1 || open === undefined) {
    return null;
  }
  const [only] = live;
  const shared = !new Money(only.amount).eq(only.paymentAmount);
  return shared || new Money(open).gt(0) ? null : only.paidOn;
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
    sentAt: iso(doc.sentAt),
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
  const preview =
    (doc.status === "draft" || doc.status === "booked") && doc.contactId
      ? await counterpartyPreview(db, orgId, doc)
      : null;
  const { credited, ...more } = await extrasOf(db, orgId, doc);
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
  const balance = balanceOf(doc, credited);
  return {
    ...summaryOf(doc, found.name, balance, await allowedActionsFor(db, doc)),
    ...more,
    paidOn: paidOnOf(doc, more.payments, balance?.openBalance),
    version: versionOf(doc.updatedAt),
    credited,
    counterpartyDetails: asAddress(doc.counterpartyDetails),
    contactEmail: found.email,
    contactPreview: preview,
    issuedAt: iso(doc.issuedAt),
    voidedAt: iso(doc.voidedAt),
    notices: noticesOf(doc, more.links, preview, more.submissions),
    lines: lines.map((l) => ({
      ...l,
      taxes: taxes.filter((t) => t.lineId === l.id),
    })),
  };
}
