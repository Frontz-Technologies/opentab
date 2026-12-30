"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { contextForWeb, execute } from "@/lib/capabilities";
import { getFxRate } from "@/lib/fx";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { authorizeSession } from "@/lib/permissions";
import { saleRefusal } from "./sale-refusal";
import {
  SALE_SCREENS,
  type IssuedSaleKind,
  type SaleKind,
} from "./sale-screen";

/** What a button gets back: done, or the key of the text to show (and the amount it names). */
export type SaleResult =
  | { ok: true }
  | {
      ok: false;
      key: string;
      amount?: string;
      code?: string;
      line?: number;
      documentId?: string;
      start?: string;
      end?: string;
    };

const id = z.uuid();
const kindField = z.enum(["invoice", "credit_note"]).default("invoice");
const act = z.strictObject({
  id,
  version: z.string().regex(/^\d{1,16}$/),
  kind: kindField,
});
const key = z.string().regex(/^[A-Za-z0-9._:-]{1,255}$/);
const payment = z.strictObject({
  id,
  attemptKey: key,
  paidOn: z.iso.date(),
  amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  exchangeRate: z
    .string()
    .regex(/^\d{1,6}(\.\d{1,8})?$/)
    .optional(),
});

const resolve = z.strictObject({
  id,
  answer: z.enum(["absent", "present"]),
  externalId: z.string().trim().min(1).max(100).optional(),
  kind: kindField,
});

const refused = (k: string) => ({
  ok: false as const,
  key: k,
  ...(k === "noPermission" && { code: "forbidden" }),
});

/** One call into the capability layer (the caller has checked the session), then the list and the page are read again. A credit note also changes the open amount of its invoice, so that list is read again too. */
async function call(
  name: Parameters<typeof execute>[0],
  input: unknown,
  documentId: string,
  kind: SaleKind = "invoice",
  attemptKey?: string,
): Promise<SaleResult> {
  const ctx = await contextForWeb();
  const result = await execute(
    name,
    input,
    attemptKey ? { ...ctx, idempotencyKey: attemptKey } : ctx,
  );
  if (!result.ok) return { ok: false, ...(await saleRefusal(result.error)) };
  const path = SALE_SCREENS[kind].path;
  revalidatePath(path);
  revalidatePath(`${path}/${documentId}`);
  if (kind === "credit_note") revalidatePath("/invoices", "layout");
  return { ok: true };
}

/** The first checked input, or the general text: the capability checks it again. */
async function acting<T extends { id: string }>(
  schema: z.ZodType<T>,
  raw: unknown,
  run: (input: T) => Promise<SaleResult>,
): Promise<SaleResult> {
  if (!(await authorizeSession("books.write"))) return refused("noPermission");
  const parsed = schema.safeParse(raw);
  return parsed.success ? run(parsed.data) : refused("generic");
}

const onSale = (
  name: (kind: IssuedSaleKind) => Parameters<typeof execute>[0],
  raw: unknown,
) =>
  acting(act, raw, ({ kind, ...input }) =>
    call(name(kind), input, input.id, kind),
  );

export async function issueSale(raw: unknown) {
  return onSale((kind) => `issue_${kind}`, raw);
}
export async function sendSale(raw: unknown) {
  return onSale((kind) => `send_${kind}`, raw);
}
export async function cancelSale(raw: unknown) {
  return onSale((kind) => `void_${kind}`, raw);
}
export async function deleteSale(raw: unknown) {
  return onSale((kind) => `delete_${kind}`, raw);
}

export async function restoreSale(raw: unknown) {
  return acting(
    z.strictObject({ id, kind: kindField }),
    raw,
    ({ kind, ...input }) => call(`restore_${kind}`, input, input.id, kind),
  );
}

const quoteAct = z.strictObject({ id, version: act.shape.version });

export async function sendQuote(raw: unknown) {
  return acting(quoteAct, raw, (i) => call("send_quote", i, i.id, "quote"));
}
export async function acceptQuote(raw: unknown) {
  return acting(quoteAct, raw, (i) => call("accept_quote", i, i.id, "quote"));
}
export async function rejectQuote(raw: unknown) {
  return acting(quoteAct, raw, (i) => call("reject_quote", i, i.id, "quote"));
}
export async function deleteQuote(raw: unknown) {
  return acting(quoteAct, raw, (i) => call("delete_quote", i, i.id, "quote"));
}
export async function restoreQuote(raw: unknown) {
  return acting(z.strictObject({ id }), raw, (i) =>
    call("restore_quote", i, i.id, "quote"),
  );
}

/** The draft invoice of an accepted quote, or the text to show; a second call answers the first invoice. */
export async function convertQuoteToInvoice(
  raw: unknown,
): Promise<
  { ok: true; invoiceId: string } | Extract<SaleResult, { ok: false }>
> {
  if (!(await authorizeSession("books.write"))) return refused("noPermission");
  const parsed = quoteAct.safeParse(raw);
  if (!parsed.success) return refused("generic");
  const ctx = await contextForWeb();
  const result = await execute("convert_quote", parsed.data, ctx);
  if (!result.ok) return { ok: false, ...(await saleRefusal(result.error)) };
  revalidatePath("/quotes", "layout");
  revalidatePath("/invoices", "layout");
  return { ok: true, invoiceId: result.data.invoiceId };
}

/** One payment per `attemptKey`: the dialog sends the same key for the same attempt. */
export async function recordSalePayment(raw: unknown) {
  return acting(payment, raw, ({ attemptKey, ...input }) =>
    call("record_payment_invoice", input, input.id, "invoice", attemptKey),
  );
}

export async function voidSalePayment(raw: unknown) {
  const schema = z.strictObject({ id: z.uuid(), invoiceId: id });
  return acting(schema, raw, (i) =>
    call("void_payment", { id: i.id }, i.invoiceId),
  );
}

export async function resolveSend(raw: unknown) {
  return acting(resolve, raw, ({ kind, ...i }) =>
    call(`resolve_send_${kind}`, { ...i, integration: "mydata" }, i.id, kind),
  );
}

export async function cancelCopyAgain(raw: unknown) {
  return acting(z.strictObject({ id }), raw, (i) =>
    call("cancel_copy_invoice", i, i.id),
  );
}

/** The day's rate of a foreign currency against the organisation's own, or the text that none is known. */
export async function saleRate(
  raw: unknown,
): Promise<{ ok: true; rate: string } | { ok: false; key: string }> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const parsed = z
    .strictObject({ currency: z.string().length(3), date: z.iso.date() })
    .safeParse(raw);
  if (!parsed.success) return refused("generic");
  const found = await getFxRate(
    new Date(`${parsed.data.date}T00:00:00Z`),
    parsed.data.currency as SupportedCurrencyCode,
    session.org.defaultCurrency as SupportedCurrencyCode,
  );
  return found.kind === "Hit" || found.kind === "StaleFallbackUsed"
    ? { ok: true as const, rate: found.value.rate.toFixed(8) }
    : refused("rateRequired");
}
