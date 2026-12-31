import { createHash } from "node:crypto";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  contacts,
  documentAttachments,
  documentLinks,
  documents,
  documentSeries,
  files,
  organisations,
  paymentAllocations,
  payments,
  products,
} from "@opentab/db/schema";
import {
  balanceOf,
  creditedAmount,
  lockBillPayments,
  PURCHASE_KINDS,
  type Kind,
} from "@/lib/books";
import { enabledIntegrations, sendDestinations } from "@/lib/country";
import type { HandlerContext } from "../../core/context";
import type { Facts } from "../../core/diff";
import { sameBills, type NewBill } from "./same-bill";
import { waiting } from "./send-queue";
import { viewOf } from "./view";

/** The lines and payments a preview lists one by one; a longer list shows `lineCount`. */
const SHOWN = 50;

/**
 * Always in the diff, changed or not: what a person relies on when they
 * approve, so the run compares it too (`facts` fields, see `define.ts`).
 */
export const ALWAYS_SHOWN = [
  "kind",
  "status",
  "number",
  "contact",
  "counterpartyName",
  "taxId",
  "country",
  "issueDate",
  "dueDate",
  "currency",
  "netTotal",
  "vatTotal",
  "payableTotal",
  "openBalance",
  "paidOn",
  "file",
  "lineCount",
  "notices",
  "sentBefore",
  "destination",
  "payment.paidOn",
  "payment.amount",
  "payment.currency",
  "payment.payer",
  "payment.state",
  "documents.*",
] as const;

type View = Awaited<ReturnType<typeof viewOf>>;
type Tax = View["lines"][number]["taxes"][number];

const taxLabel = (t: Tax) =>
  [
    `${t.taxType === "vat" ? "VAT" : t.taxType}${t.rate ? ` ${Number(t.rate)}%` : ""}`,
    t.categoryCode && `(${t.categoryCode})`,
    (t.exemptionReasonCode || t.exemptionReasonText) &&
      `exempt ${t.exemptionReasonCode ?? ""}: ${t.exemptionReasonText ?? ""}`,
    `base ${t.baseAmount} tax ${t.amount}`,
  ]
    .filter(Boolean)
    .join(" ");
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

/**
 * The open balance of each credited document as it is now, keyed by what a
 * person knows it by. Documents that look the same are counted in id order:
 * bills need no number, and two suppliers can use the same one.
 */
async function creditedOpen(db: Db, orgId: string, ids: string[]) {
  const open: Facts = {};
  if (ids.length === 0) return open;
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)))
    .orderBy(asc(documents.id));
  const seen = new Map<string, number>();
  for (const row of rows) {
    const credited = await creditedAmount(db, orgId, row.id);
    const label = `${row.number ?? "no number"} ${row.issueDate} ${row.payableTotal}`;
    const nth = (seen.get(label) ?? 0) + 1;
    seen.set(label, nth);
    open[`credits.${label}${nth > 1 ? ` (${nth})` : ""}.openBalance`] =
      balanceOf(row, credited)?.openBalance ?? null;
  }
  return open;
}

const creditIds = (v: View) =>
  v.links
    .filter((l) => l.type === "credits" && l.direction === "from")
    .map((l) => l.documentId);

const digest = (rest: unknown[]) =>
  rest.length === 0
    ? null
    : createHash("sha256").update(JSON.stringify(rest)).digest("hex");

/** One line, flat; a product shows by its name. */
function lineFacts(
  l: View["lines"][number],
  i: number,
  names: Map<string, string>,
) {
  const p = `lines.${i}.`;
  return {
    [`${p}name`]: l.name,
    [`${p}description`]: l.description,
    [`${p}product`]: (l.productId && names.get(l.productId)) || null,
    [`${p}quantity`]: l.quantity,
    [`${p}unitPrice`]: l.unitPrice,
    [`${p}unit`]: l.unitCode,
    [`${p}taxes`]: l.taxes.map(taxLabel).sort().join("; ") || null,
    [`${p}netAmount`]: l.netAmount,
  } as Facts;
}

const paymentText = (p: View["payments"][number]) =>
  `${p.paidOn} ${p.amount} ${p.currencyCode}${p.reference ? ` ${p.reference}` : ""} (${p.voidedAt ? "void" : "active"})`;
const linkText = (l: View["links"][number]) =>
  `${l.type} ${l.direction === "to" ? "by " : ""}${named(l.kind, l.number)}${l.amount ? ` ${l.amount}` : ""}`;

/** Hidden digest of what lies past the shown ones, and a visible flag when it differs from before. */
function beyond(f: Facts, name: string, rest: unknown[], before?: Facts) {
  const now = digest(rest);
  f[`_${name}`] = now;
  const was = before?.[`_${name}`] ?? null;
  const key = `more${name[0].toUpperCase()}${name.slice(1)}Changed`;
  f[key] = was !== null && now !== null && was !== now ? true : null;
}

/** What the document shows now, flat: no ids, times or other records without a name. */
function flatten(
  v: View,
  open: Facts,
  names: Map<string, string>,
  before?: Facts,
): Facts {
  // A number this run hands out is not known yet: it shows as `next`.
  const ours = !PURCHASE_KINDS.includes(v.kind as Kind);
  const handedOut = !!before && ours && !!v.number && !before.number;
  const f: Facts = {
    kind: v.kind,
    status: v.status,
    number: handedOut ? "next" : v.number,
    contact: v.contactName,
    _contact: v.contactId,
    contactReplaced:
      before?._contact &&
      v.contactId &&
      before._contact !== v.contactId &&
      before.contact === v.contactName
        ? true
        : null,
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
    deleted: v.deletedAt ? true : null,
    notices: v.notices.join(", ") || null,
    lineCount: v.lines.length,
    ...open,
  };
  v.lines.forEach((l, i) => {
    if (i < SHOWN) Object.assign(f, lineFacts(l, i, names));
  });
  beyond(
    f,
    "lines",
    v.lines.slice(SHOWN).map((l, i) => lineFacts(l, i, names)),
    before,
  );
  // One text per payment: a payment that is voided changes its own text.
  v.payments
    .slice(0, SHOWN)
    .forEach((p, i) => (f[`payments.${i}`] = paymentText(p)));
  beyond(f, "payments", v.payments.slice(SHOWN).map(paymentText), before);
  v.links.slice(0, SHOWN).forEach((l, i) => (f[`links.${i}`] = linkText(l)));
  beyond(f, "links", v.links.slice(SHOWN).map(linkText), before);
  return f;
}

/** The connected integrations the send worker sends this kind to, as codes; "none" when there is no one. */
async function destinationOf(db: Db, orgId: string, kind: string) {
  const [org] = await db
    .select({ country: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  const integrations = await enabledIntegrations(db, {
    id: orgId,
    countryCode: org.country,
  });
  return sendDestinations({ integrations }, kind).join(",") || "none";
}

/** The prefix of the series the user picked; null while the kind's default one applies. */
async function seriesPrefix(db: Db, orgId: string, id: string | null) {
  if (!id) return null;
  const [row] = await db
    .select({ prefix: documentSeries.prefix })
    .from(documentSeries)
    .where(and(eq(documentSeries.orgId, orgId), eq(documentSeries.id, id)));
  return row?.prefix ?? null;
}

/** The names of the files attached to the document. */
async function fileNames(db: Db, orgId: string, id: string) {
  const rows = await db
    .select({ name: files.originalName })
    .from(documentAttachments)
    .innerJoin(
      files,
      and(
        eq(files.orgId, documentAttachments.orgId),
        eq(files.id, documentAttachments.fileId),
      ),
    )
    .where(
      and(
        eq(documentAttachments.orgId, orgId),
        eq(documentAttachments.documentId, id),
      ),
    )
    .orderBy(asc(files.originalName));
  return rows.map((r) => r.name).join(", ") || null;
}

type Options = {
  /** A write that names the version it read: any later save by someone else is a change. */
  version?: boolean;
  /** Send: is a delivery of this document queued? */
  waiting?: (db: Db, orgId: string, id: string) => Promise<boolean>;
  /** Send: the integrations the worker would pick, as codes ("none" when there is no one). */
  destination?: boolean;
};

/**
 * The document as the database holds it, after locking its active payments
 * (a bill only, as the writers in lib/books do), then it and every document it
 * is linked to (and the ones a save is about to link), in one id order.
 * Nothing to show for an unknown id: the handler then answers "not found".
 */
async function documentFacts(
  ctx: HandlerContext,
  kind: Kind,
  id: string | undefined,
  linking: string[] = [],
  opts: Options = {},
  before?: Facts,
): Promise<Facts> {
  const { db, principal } = ctx;
  const { orgId } = principal;
  if (!id) {
    // A create has nothing yet; what it will credit is read as it is now.
    if (linking.length === 0) return {};
    await lockDocumentSet(db, orgId, linking);
    const ids = [...new Set(linking)].sort();
    return { ...(await creditedOpen(db, orgId, ids)), _credits: ids.join(",") };
  }
  if (kind === "bill") await lockBillPayments(db, orgId, id);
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
  const productIds = view.lines.flatMap((l) =>
    l.productId ? [l.productId] : [],
  );
  const names = new Map(
    productIds.length === 0
      ? []
      : (
          await db
            .select({ id: products.id, name: products.name })
            .from(products)
            .where(
              and(eq(products.orgId, orgId), inArray(products.id, productIds)),
            )
        ).map((p) => [p.id, p.name]),
  );
  // Read before the write as well: the credit that a save adds is a change in these.
  const kept = ((before?._credits as string | undefined) ?? "")
    .split(",")
    .filter(Boolean);
  const credited = [
    ...new Set([...creditIds(view), ...linking, ...kept]),
  ].sort();
  const f = flatten(
    view,
    await creditedOpen(db, orgId, credited),
    names,
    before,
  );
  f.series = await seriesPrefix(db, orgId, view.seriesId);
  if (PURCHASE_KINDS.includes(kind)) {
    f.file = await fileNames(db, orgId, id);
  }
  if (credited.length > 0) f._credits = credited.join(",");
  if (opts.version)
    f._version = before ? (before._version ?? null) : view.version;
  if (opts.waiting) {
    f.sentBefore = before ? (before.sentBefore ?? false) : view.sentAt !== null;
    f.queued = await opts.waiting(db, orgId, id);
  }
  if (opts.destination) f.destination = await destinationOf(db, orgId, kind);
  return f;
}

type Ids = { id?: string; credits?: { documentId: string }[] };

/** What the search before a create found, kept with the facts it returned: not a fact, so never in a diff. */
const foundBefore = new WeakMap<Facts, string | null>();

/** `facts` of every write on a document: the id comes from the input, or from the output of a create. */
const kindFacts =
  (kind: Kind, opts?: Options) =>
  async (
    ctx: HandlerContext,
    input: object,
    output?: object,
    before?: Facts,
  ): Promise<Facts> => {
    // A create that found its attemptId used writes nothing and shows only
    // that, unless the resend rewrites an open sale draft.
    const made = output as { replayed?: boolean; status?: string } | undefined;
    if (
      made?.replayed &&
      (PURCHASE_KINDS.includes(kind) || made.status !== "draft")
    ) {
      return { replayed: true };
    }
    const id = (output as Ids | undefined)?.id ?? (input as Ids).id;
    const facts = await documentFacts(
      ctx,
      kind,
      id,
      (input as Ids).credits?.map((c) => c.documentId),
      opts,
      before,
    );
    if (kind !== "bill" || (input as Ids).id) return facts;
    // Searched before the write, shown with what the write made.
    if (!id) {
      foundBefore.set(
        facts,
        await sameBills(ctx.db, ctx.principal.orgId, input as NewBill),
      );
      return facts;
    }
    const same = before && foundBefore.get(before);
    return same ? { ...facts, possibleDuplicate: same } : facts;
  };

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
    before?: Facts,
  ) => ({
    ...(await documentFacts(
      ctx,
      kind,
      input.id,
      [],
      { version: true },
      before,
    )),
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
  before?: Facts,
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
    const hidden = `_documents.${i}.version`;
    f[hidden] = before ? (before[hidden] ?? null) : v.version;
  }
  return f;
}

/** `facts` of an act on a document; a send also shows if a delivery waits and, for an invoice or credit note, where it goes. */
export const actFacts = (kind: Kind, action: string) =>
  kindFacts(kind, {
    version: true,
    ...(action === "send" && {
      waiting: (db: Db, orgId: string, id: string) =>
        waiting(db, orgId, id, "send"),
      destination: kind === "invoice" || kind === "credit_note",
    }),
  });

/** The `facts` and `shown` of every write of a kind. */
export const previewOf = (kind: Kind) => ({
  facts: kindFacts(kind),
  shown: ALWAYS_SHOWN,
});
