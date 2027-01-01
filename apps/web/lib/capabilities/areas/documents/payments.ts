import { z } from "zod";
import { closeStaleDoubts } from "@/lib/inbox";
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
} from "drizzle-orm";
import { documents, paymentAllocations, payments } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { Money, voidPayment } from "@/lib/books";
import { paymentIdSchema, searchPaymentsSchema } from "@/lib/entities";
import { defineCapability, type Surface } from "../../core/define";
import { defineEntity } from "../../core/entities";
import { isoDate, nullableText } from "../output";
import { ACTIVITY_TYPE } from "@/lib/entities";
import type { Kind } from "@/lib/books";
import { recordDocumentActivity } from "./activity";
import { notFound, translate } from "./errors";
import { ALWAYS_SHOWN, voidPaymentFacts } from "./facts";

export const paymentEntity = defineEntity({
  name: "payment",
  title: "payment",
  description: "Money received or paid, applied to one or more documents.",
  singleton: false,
});

/** A payment with every document it paid and the share of each. */
export const paymentView = z.object({
  id: z.uuid(),
  direction: z.enum(["in", "out"]),
  paidOn: z.string(),
  amount: z.string(),
  unallocated: z.string(),
  currencyCode: z.string(),
  exchangeRate: z.string(),
  reference: nullableText,
  notes: nullableText,
  contactId: z.uuid().nullable(),
  voidedAt: isoDate.nullable(),
  allocations: z.array(
    z.object({
      documentId: z.uuid(),
      kind: z.string(),
      number: nullableText,
      amount: z.string(),
    }),
  ),
});
type PaymentView = z.infer<typeof paymentView>;
type PaymentRow = typeof payments.$inferSelect;

/** The shares of the payments on one page, read in one query. */
async function viewsOf(
  db: Db,
  orgId: string,
  rows: PaymentRow[],
): Promise<PaymentView[]> {
  const shares = rows.length
    ? await db
        .select({
          paymentId: paymentAllocations.paymentId,
          documentId: paymentAllocations.documentId,
          kind: documents.kind,
          number: documents.number,
          amount: paymentAllocations.amount,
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
            inArray(
              paymentAllocations.paymentId,
              rows.map((r) => r.id),
            ),
          ),
        )
    : [];
  return rows.map((p) => {
    const own = shares.filter((s) => s.paymentId === p.id);
    return {
      id: p.id,
      direction: p.direction as "in" | "out",
      paidOn: p.paidOn,
      amount: p.amount,
      unallocated: own
        .reduce((left, s) => left.minus(s.amount), new Money(p.amount))
        .toFixed(2),
      currencyCode: p.currencyCode,
      exchangeRate: p.exchangeRate,
      reference: p.reference,
      notes: p.notes,
      contactId: p.contactId,
      voidedAt: p.voidedAt?.toISOString() ?? null,
      allocations: own.map(({ paymentId: _p, ...s }) => s),
    };
  });
}

async function paymentOf(db: Db, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.orgId, orgId), eq(payments.id, id)));
  if (!row) throw notFound("Payment");
  return (await viewsOf(db, orgId, [row]))[0];
}

/** The payment capabilities; rules stay in lib/books, these only read and call `voidPayment`. */
export function paymentCapabilities(spec: { surfaces: readonly Surface[] }) {
  const base = { entity: "payment", surfaces: spec.surfaces } as const;
  const search = defineCapability({
    ...base,
    name: "search_payments",
    operation: "search",
    effect: "read",
    risk: "R0",
    permission: "books.read",
    title: "Search payments",
    description:
      "Finds payments by document, contact, direction, status (active or void) and payment date, newest first. One page (limit up to 50, offset for the next) with the shares of every document each payment paid, and the total of the whole filter.",
    input: searchPaymentsSchema,
    output: z.object({ items: z.array(paymentView), total: z.number().int() }),
    handler: async (ctx, f) => {
      const { orgId } = ctx.principal;
      const where = and(
        eq(payments.orgId, orgId),
        f.contactId ? eq(payments.contactId, f.contactId) : undefined,
        f.direction ? eq(payments.direction, f.direction) : undefined,
        f.status === "void" ? isNotNull(payments.voidedAt) : undefined,
        f.status === "active" ? isNull(payments.voidedAt) : undefined,
        f.paidFrom ? gte(payments.paidOn, f.paidFrom) : undefined,
        f.paidTo ? lte(payments.paidOn, f.paidTo) : undefined,
        f.documentId
          ? inArray(
              payments.id,
              ctx.db
                .select({ id: paymentAllocations.paymentId })
                .from(paymentAllocations)
                .where(
                  and(
                    eq(paymentAllocations.orgId, orgId),
                    eq(paymentAllocations.documentId, f.documentId),
                  ),
                ),
            )
          : undefined,
      );
      const [{ total }] = await ctx.db
        .select({ total: count() })
        .from(payments)
        .where(where);
      const rows = await ctx.db
        .select()
        .from(payments)
        .where(where)
        .orderBy(desc(payments.paidOn), desc(payments.id))
        .limit(f.limit ?? 20)
        .offset(f.offset ?? 0);
      return { items: await viewsOf(ctx.db, orgId, rows), total };
    },
  });
  const get = defineCapability({
    ...base,
    name: "get_payment",
    operation: "get",
    effect: "read",
    risk: "R0",
    permission: "books.read",
    title: "Get payment",
    description:
      "Returns one payment with every document it paid and the share of each.",
    input: paymentIdSchema,
    output: paymentView,
    handler: (ctx, { id }) => paymentOf(ctx.db, ctx.principal.orgId, id),
  });
  const voided = defineCapability({
    ...base,
    name: "void_payment",
    operation: "act",
    action: "void",
    target: "record",
    effect: "write",
    risk: "R2",
    permission: "books.write",
    title: "Void payment",
    description:
      "Voids a payment and opens again every document it paid. A void payment cannot be voided twice.",
    input: paymentIdSchema,
    output: paymentView,
    // The payment can be on documents of either side.
    revalidate: () => [
      { path: "/invoices", layout: true },
      { path: "/credit-notes", layout: true },
      { path: "/expenses", layout: true },
      "/inbox",
      "/dashboard",
      "/reports",
    ],
    facts: (ctx, { id }, _output, before) => voidPaymentFacts(ctx, id, before),
    shown: ALWAYS_SHOWN,
    handler: async (ctx, { id }) => {
      const { orgId } = ctx.principal;
      try {
        await voidPayment(ctx.db, { orgId, paymentId: id, now: ctx.now() });
        await closeStaleDoubts(ctx.db, orgId);
        const view = await paymentOf(ctx.db, orgId, id);
        // Every document the payment paid gets its own history row.
        for (const share of view.allocations) {
          await recordDocumentActivity(ctx, {
            kind: share.kind as Kind,
            id: share.documentId,
            type: ACTIVITY_TYPE.DOCUMENT_PAYMENT_VOIDED,
            payload: { paymentId: id },
          });
        }
        return view;
      } catch (e) {
        throw translate(e);
      }
    },
  });
  return [search, get, voided];
}
