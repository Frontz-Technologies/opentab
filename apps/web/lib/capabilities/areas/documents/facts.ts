import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  contacts,
  documentLinks,
  documents,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import { balanceOf, creditedAmount, type Kind } from "@/lib/books";
import type { HandlerContext } from "../../core/context";
import type { Facts } from "../../core/diff";
import { viewOf } from "./view";

/** The lines and payments a preview lists one by one; a longer list shows `lineCount`. */
const SHOWN = 50;

type View = Awaited<ReturnType<typeof viewOf>>;
type Tax = View["lines"][number]["taxes"][number];

const taxLabel = (t: Tax) =>
  `${t.taxType === "vat" ? "VAT" : t.taxType}${t.rate ? ` ${Number(t.rate)}%` : ""}`;
const named = (kind: string, number: string | null) =>
  `${kind} ${number ?? "no number"}`;

/**
 * Locks documents in id order, the order `lockDocuments` in lib/books uses, so
 * a writer that takes the same documents never waits for us in a circle. An
 * id that is missing or belongs to another organisation is left out.
 */
export async function lockDocumentSet(db: Db, orgId: string, ids: string[]) {
  if (ids.length === 0) return;
  await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), inArray(documents.id, [...new Set(ids)])),
    )
    .orderBy(asc(documents.id))
    .for("update");
}

/** The open balance of each invoice this document credits, as it is now. */
async function creditedOpen(db: Db, orgId: string, view: View) {
  const open = new Map<string, string | null>();
  for (const l of view.links) {
    if (l.type !== "credits" || l.direction !== "from") continue;
    const [row] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.id, l.documentId)));
    if (row) {
      const credited = await creditedAmount(db, orgId, row.id);
      open.set(l.documentId, balanceOf(row, credited)?.openBalance ?? null);
    }
  }
  return open;
}

/** What the document shows now, flat: no ids, times or other records without a name. */
function flatten(v: View, open: Map<string, string | null>): Facts {
  const f: Facts = {
    kind: v.kind,
    status: v.status,
    number: v.number,
    contact: v.contactName,
    counterpartyName: v.counterpartyName,
    taxId: v.counterpartyTaxId ?? v.contactPreview?.counterpartyTaxId ?? null,
    country:
      v.counterpartyCountry ?? v.contactPreview?.counterpartyCountry ?? null,
    category: v.categoryName,
    issueDate: v.issueDate,
    dueDate: v.dueDate,
    validUntil: v.validUntil,
    currency: v.currencyCode,
    exchangeRate: v.exchangeRate,
    pricesIncludeTax: v.pricesIncludeTax,
    amountsMode: v.amountsMode,
    netTotal: v.totals.taxExclusiveTotal,
    vatTotal: v.totals.vatTotal,
    grossTotal: v.totals.taxInclusiveTotal,
    withholdingTotal: v.totals.withholdingTotal,
    otherTaxTotal: v.totals.otherTaxTotal,
    payableTotal: v.totals.payableTotal,
    paidTotal: v.totals.paidTotal,
    credited: v.credited,
    openBalance: v.openBalance,
    paymentState: v.paymentState,
    paidOn: v.paidOn,
    notes: v.notes,
    terms: v.terms,
    internalNotes: v.internalNotes,
    reason: v.reason,
    reasonNote: v.reasonNote,
    voidReason: v.voidReason,
    notices: v.notices.join(", ") || null,
    lineCount: v.lines.length,
  };
  v.lines.slice(0, SHOWN).forEach((l, i) => {
    f[`lines.${i}.name`] = l.name;
    f[`lines.${i}.description`] = l.description;
    f[`lines.${i}.quantity`] = l.quantity;
    f[`lines.${i}.unitPrice`] = l.unitPrice;
    f[`lines.${i}.unit`] = l.unitCode;
    f[`lines.${i}.taxes`] = l.taxes.map(taxLabel).join(", ") || null;
    f[`lines.${i}.netAmount`] = l.netAmount;
  });
  // One text per payment: a payment that is voided changes its own text.
  v.payments.slice(0, SHOWN).forEach((p, i) => {
    const ref = p.reference ? ` ${p.reference}` : "";
    f[`payments.${i}`] =
      `${p.paidOn} ${p.amount} ${p.currencyCode}${ref} (${p.voidedAt ? "void" : "active"})`;
  });
  v.links.slice(0, SHOWN).forEach((l, i) => {
    const by = l.direction === "to" ? "by " : "";
    const amount = l.amount ? ` ${l.amount}` : "";
    f[`links.${i}`] = `${l.type} ${by}${named(l.kind, l.number)}${amount}`;
    if (open.has(l.documentId))
      f[`links.${i}.openBalance`] = open.get(l.documentId)!;
  });
  return f;
}

/**
 * The document as the database holds it, after locking it and every document
 * it is linked to (and the ones a save is about to link), in one id order.
 * Nothing to show for an unknown id: the handler then answers "not found".
 */
export async function documentFacts(
  ctx: HandlerContext,
  kind: Kind,
  id: string | undefined,
  linking: string[] = [],
): Promise<Facts> {
  if (!id) return {};
  const { db, principal } = ctx;
  const { orgId } = principal;
  const linked = await db
    .select({
      from: documentLinks.fromDocumentId,
      to: documentLinks.toDocumentId,
    })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        or(
          eq(documentLinks.fromDocumentId, id),
          eq(documentLinks.toDocumentId, id),
        ),
      ),
    );
  await lockDocumentSet(db, orgId, [
    id,
    ...linked.flatMap((l) => [l.from, l.to]),
    ...linking,
  ]);
  const [mine] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, id),
        eq(documents.kind, kind),
      ),
    );
  if (!mine) return {};
  const view = await viewOf(db, orgId, id, kind);
  return flatten(view, await creditedOpen(db, orgId, view));
}

type Ids = { id?: string; credits?: { documentId: string }[] };

/** `facts` of every write on a document: the id comes from the input, or from the output of a create. */
export const kindFacts =
  (kind: Kind) => (ctx: HandlerContext, input: object, output?: object) =>
    documentFacts(
      ctx,
      kind,
      (output as Ids | undefined)?.id ?? (input as Ids).id,
      (input as Ids).credits?.map((c) => c.documentId),
    );

/** One payment: its figures and the name of the payer, under a prefix. */
async function paymentBlock(
  db: Db,
  orgId: string,
  paymentId: string,
): Promise<Facts> {
  const [p] = await db
    .select({
      direction: payments.direction,
      paidOn: payments.paidOn,
      amount: payments.amount,
      currency: payments.currencyCode,
      exchangeRate: payments.exchangeRate,
      reference: payments.reference,
      notes: payments.notes,
      voidedAt: payments.voidedAt,
      payer: contacts.displayName,
    })
    .from(payments)
    .leftJoin(
      contacts,
      and(
        eq(contacts.orgId, payments.orgId),
        eq(contacts.id, payments.contactId),
      ),
    )
    .where(and(eq(payments.orgId, orgId), eq(payments.id, paymentId)));
  if (!p) return {};
  return {
    "payment.direction": p.direction,
    "payment.paidOn": p.paidOn,
    "payment.amount": p.amount,
    "payment.currency": p.currency,
    "payment.exchangeRate": p.exchangeRate,
    "payment.reference": p.reference,
    "payment.notes": p.notes,
    "payment.payer": p.payer,
    "payment.state": p.voidedAt ? "void" : "active",
  };
}

/** A payment on a document: the document, and the payment that the run made. */
export const recordPaymentFacts =
  (kind: Kind) =>
  async (
    ctx: HandlerContext,
    input: { id: string },
    output?: { paymentId: string },
  ) => ({
    ...(await documentFacts(ctx, kind, input.id)),
    ...(output &&
      (await paymentBlock(ctx.db, ctx.principal.orgId, output.paymentId))),
  });

/**
 * A payment to void: locked first, then the documents it paid in id order (as
 * `voidPayment` does); what it was and, per document, what that document shows.
 */
export async function voidPaymentFacts(
  ctx: HandlerContext,
  id: string,
): Promise<Facts> {
  const { db, principal } = ctx;
  const { orgId } = principal;
  const locked = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.orgId, orgId), eq(payments.id, id)))
    .for("update");
  if (locked.length === 0) return {};
  const shares = await db
    .select({
      documentId: paymentAllocations.documentId,
      amount: paymentAllocations.amount,
      kind: documents.kind,
    })
    .from(paymentAllocations)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, paymentAllocations.orgId),
        eq(documents.id, paymentAllocations.documentId),
      ),
    )
    .where(
      and(
        eq(paymentAllocations.orgId, orgId),
        eq(paymentAllocations.paymentId, id),
      ),
    )
    .orderBy(asc(paymentAllocations.documentId));
  await lockDocumentSet(
    db,
    orgId,
    shares.map((s) => s.documentId),
  );
  const f = await paymentBlock(db, orgId, id);
  for (const [i, s] of shares.slice(0, SHOWN).entries()) {
    const v = await viewOf(db, orgId, s.documentId, s.kind as Kind);
    f[`documents.${i}`] = `${named(v.kind, v.number)} ${s.amount}`;
    f[`documents.${i}.status`] = v.status;
    f[`documents.${i}.openBalance`] = v.openBalance;
    f[`documents.${i}.paidOn`] = v.paidOn;
  }
  return f;
}
