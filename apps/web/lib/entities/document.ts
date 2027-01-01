import { z } from "zod";
import { UNIT_CODES } from "@/lib/books/client";
import type { Kind } from "@/lib/books";
import { UNIT_CODE_HELP } from "./document-line";
import { NUMBER_INVALID_MESSAGE, numberInput } from "./number-input";

/**
 * Input of the document capabilities, one strict set per kind (rules live in
 * lib/books). What `get` returns for a line goes back unchanged: read-only
 * keys are ignored, null means "none".
 */
export const MAX_LINE_TAXES = 5;
const MAX = {
  lines: 1000,
  taxes: MAX_LINE_TAXES,
  text: 4000,
  page: 50,
  reason: 500,
  credits: 100,
};
/** Why a credit is given: the words the table allows (`document_reason_valid`). */
const REASONS = ["return", "correction", "discount", "other"] as const;
/** Notes and terms: long enough for what a source stores, so `get` can send them back. */
const MAX_NOTE = 50_000;

const DOCUMENT_TEXT_MESSAGE = "text_invalid";

/** Blank text is null; outer spaces go unless `asWritten` (a line's text, which `get` sends back unchanged). */
const text = (max: number, asWritten = false) =>
  z
    .string()
    .max(max, { error: DOCUMENT_TEXT_MESSAGE })
    .transform((s) => (s.trim() === "" ? null : asWritten ? s : s.trim()));
const nullableText = (max: number) => text(max).nullable();
const freeText = (max: number) => text(max, true).nullable();
/** A line's description: only "" is none; spaces stay as sent, so `get` can send it back. */
const exactText = (max: number) =>
  z
    .string()
    .max(max, { error: DOCUMENT_TEXT_MESSAGE })
    .transform((s) => (s === "" ? null : s))
    .nullable();

const decimal = (whole: number, decimals: number) =>
  z.string().regex(new RegExp(`^\\d{1,${whole}}(\\.\\d{1,${decimals}})?$`), {
    error: NUMBER_INVALID_MESSAGE,
  });

const rate = z.string().regex(/^(100(\.0{1,4})?|\d{1,2}(\.\d{1,4})?)$/, {
  error: NUMBER_INVALID_MESSAGE,
});
const exchangeRate = z.string().regex(/^(?!0+(\.0+)?$)\d{1,10}(\.\d{1,8})?$/, {
  error: NUMBER_INVALID_MESSAGE,
});
const date = z.iso.date();

/**
 * An amount a document states, as a plain signed decimal that fits its column.
 * How many decimals the currency allows is for lib/books to say.
 */
const statedAmount = z.string().regex(/^-?\d{1,13}(\.\d{1,4})?$/, {
  error: NUMBER_INVALID_MESSAGE,
});

const taxType = z.enum(["vat", "withholding", "stamp_duty", "fee", "other"]);
const code = (re: RegExp) => z.string().regex(re);
const categoryCode = code(/^[A-Z]{1,2}$/)
  .nullable()
  .default(null);

/** The category of VAT at a plain rate, one with no exemption: S above 0, Z at 0. */
export const plainVatCategory = (rate: string | null): "S" | "Z" =>
  Number(rate) > 0 ? "S" : "Z";

export const documentTaxSchema = z.strictObject({
  taxType,
  categoryCode,
  rate: rate.nullable().default(null),
  exemptionReasonCode: z.string().max(30).nullable().optional(),
  exemptionReasonText: freeText(MAX.text).optional(),
  amount: statedAmount.optional(),
  baseAmount: statedAmount.optional(),
});

/** S and Z say only whether the rate is above 0, so a changed rate takes the category along. */
const lineTaxSchema = documentTaxSchema.transform((tax) =>
  tax.taxType === "vat" &&
  tax.rate !== null &&
  (tax.categoryCode === "S" || tax.categoryCode === "Z")
    ? { ...tax, categoryCode: plainVatCategory(tax.rate) }
    : tax,
);

const documentLineSchema = z.strictObject({
  name: z
    .string()
    .max(255)
    .refine((s) => s.trim() !== "", { error: DOCUMENT_TEXT_MESSAGE }),
  description: exactText(MAX.text).optional(),
  productId: z.uuid().nullable().optional(),
  unitCode: z.enum(UNIT_CODES).nullable().optional().describe(UNIT_CODE_HELP),
  quantity: decimal(8, 4),
  unitPrice: decimal(10, 6),
  /** Required: `[]` says the line carries no tax. */
  taxes: z.array(lineTaxSchema).max(MAX.taxes),
  // Echoed by `get`, ignored.
  id: z.uuid().optional(),
  position: z.unknown().optional(),
  netAmount: statedAmount.optional(),
});

const lines = z.array(documentLineSchema).max(MAX.lines);

/** A supplier's own number, as they wrote it: any characters but control ones. */
const purchaseNumber = z
  .string()
  .max(100)
  .regex(/^\P{Cc}*$/u, { error: "number_format_invalid" })
  .transform((s) => s.trim() || undefined);

/** The invoices a credit note credits; no amount on one link means its whole total. */
const creditsSchema = z
  .array(
    z.strictObject({
      documentId: z.uuid(),
      amount: decimal(12, 2).optional(),
    }),
  )
  .max(MAX.credits)
  .refine((a) => new Set(a.map((c) => c.documentId)).size === a.length, {
    error: "credit_duplicate",
  });

const headerFields = {
  contactId: z.uuid().nullable().optional(),
  counterpartyName: freeText(255).optional(),
  counterpartyTaxId: freeText(50).optional(),
  counterpartyCountry: code(/^[A-Z]{2}$/)
    .nullable()
    .optional(),
  seriesId: z.uuid().optional(),
  number: purchaseNumber.optional(),
  issueDate: date.optional(),
  dueDate: date.nullable().optional(),
  validUntil: date.nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  currencyCode: code(/^[A-Z]{3}$/).optional(),
  exchangeRate: exchangeRate.optional(),
  pricesIncludeTax: z.boolean().optional(),
  notes: freeText(MAX_NOTE).optional(),
  terms: freeText(MAX_NOTE).optional(),
  internalNotes: freeText(MAX_NOTE).optional(),
  reason: z.enum(REASONS).nullable().optional(),
  credits: creditsSchema.optional(),
  /** A bill is paid in full on this day; on update null takes the payment back. */
  paidOn: date.nullable().optional(),
  reasonNote: freeText(MAX_NOTE).optional(),
};

type HeaderKey = keyof typeof headerFields;

const PURCHASE: readonly Kind[] = ["bill", "supplier_credit"];
const TAKES: Partial<Record<HeaderKey, readonly Kind[]>> = {
  dueDate: ["invoice", "debit_note", "bill"],
  validUntil: ["proforma", "quote"],
  reason: ["credit_note", "supplier_credit"],
  reasonNote: ["credit_note", "supplier_credit"],
  credits: ["credit_note", "supplier_credit"],
  paidOn: ["bill"],
};
const PURCHASE_ONLY =
  "counterpartyName counterpartyTaxId counterpartyCountry categoryId number".split(
    " ",
  );

function notTaken(kind: Kind): Record<string, true> {
  const keys = (Object.keys(headerFields) as HeaderKey[]).filter((k) => {
    if (TAKES[k]) return !TAKES[k].includes(kind);
    if (k === "seriesId") return PURCHASE.includes(kind);
    return PURCHASE_ONLY.includes(k) && !PURCHASE.includes(kind);
  });
  return Object.fromEntries(keys.map((k) => [k, true]));
}

const createShape = z.strictObject({
  ...headerFields,
  /** Made once per open form; saving twice with it gives one document. */
  attemptId: z.uuid().optional(),
  /** A bill states its amounts (recorded) or has them computed from its lines (default). */
  amountsMode: z.enum(["computed", "recorded"]).optional(),
  issueDate: date,
  currencyCode: code(/^[A-Z]{3}$/),
  lines,
  /** A purchase's file, uploaded before; attached as the document is made. */
  fileId: z.uuid().optional(),
});
const updateShape = z.strictObject({
  id: z.uuid(),
  ...headerFields,
  /** A bill's own number as the supplier wrote it; a sale's number is never edited. */
  number: freeText(100).optional(),
  lines: lines.optional(),
  /** The `version` of `get`; another write since then is refused as changed elsewhere. */
  version: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
});

/** Create: a sale needs its contact, a purchase a contact or a name; quote and credit note need their own date and reason. */
export function createDocumentSchema(kind: Kind) {
  const needs: Record<string, z.ZodType> = {};
  if (kind === "quote") needs.validUntil = date;
  if (kind === "credit_note") needs.reason = z.enum(REASONS);
  return createShape
    .omit({
      ...notTaken(kind),
      ...(kind !== "bill" && { amountsMode: true }),
      // A purchase takes the file it came as.
      ...(!PURCHASE.includes(kind) && { fileId: true }),
    } as never)
    .extend(needs)
    .superRefine((d, ctx) => {
      // A bill may be paid at once without a supplier; lib/books decides when it needs one.
      const named =
        kind === "bill"
          ? true
          : PURCHASE.includes(kind)
            ? d.contactId || d.counterpartyName
            : d.contactId;
      if (!named) {
        ctx.addIssue({
          code: "custom",
          path: ["contactId"],
          message: "contact_required",
        });
      }
    }) as unknown as typeof createShape;
}

export function updateDocumentSchema(kind: Kind) {
  return updateShape
    .omit({ ...notTaken(kind), seriesId: true } as never)
    .extend(
      kind === "credit_note" ? { reason: z.enum(REASONS).optional() } : {},
    )
    .superRefine((d, ctx) => {
      if (
        Object.keys(d).filter((k) => k !== "id" && k !== "version").length === 0
      ) {
        ctx.addIssue({ code: "custom", message: "nothing_to_change" });
      }
    }) as unknown as typeof updateShape;
}

/** What an expense can still need. */
export const NEED_KINDS = ["receipt", "category", "vat"] as const;

/** `search`: filters and one page; `cursor` is the `nextCursor` of the page before. */
export const searchDocumentsSchema = z.strictObject({
  query: z.string().max(100).optional(),
  status: z.string().max(20).optional(),
  contactId: z.uuid().optional(),
  from: date.optional(),
  to: date.optional(),
  /** A whole-list filter; `open` and `overdue` count from `today` (the organisation's day when absent). */
  view: z.enum(["draft", "unpaid", "open", "paid", "overdue"]).optional(),
  today: date.optional(),
  /** Rows to skip, for a screen that pages by number; not together with `cursor`. */
  offset: numberInput({ int: true, min: 0, empty: "undefined" }).optional(),
  cursor: z.string().max(200).optional(),
  limit: numberInput({
    int: true,
    min: 1,
    max: MAX.page,
    empty: "undefined",
  }).optional(),
});

/** `search_bills`: bills and supplier credits, or one of the two. */
export const searchBillsSchema = searchDocumentsSchema.extend({
  kind: z.enum(["bill", "supplier_credit"]).optional(),
  needs: z.enum(["any", ...NEED_KINDS]).optional(),
  /** Also answer how many expenses need each fix. */
  withNeedsCounts: z.boolean().optional(),
  /** Also answer the categories a row can be given. */
  withCategories: z.boolean().optional(),
});

export const documentIdSchema = z.strictObject({ id: z.uuid() });

/** An act on a document: `version` is the one `get` returned; another write since then is refused. */
export const documentActSchema = documentIdSchema.extend({
  version: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
});

export const voidDocumentSchema = documentActSchema.extend({
  reason: nullableText(MAX.reason).optional(),
});

/** A paid bill is voided with its one whole payment only when asked. */
export const voidBillSchema = voidDocumentSchema.extend({
  withPayment: z.boolean().optional(),
});

/** A payment on one document: its currency is the document's, its direction follows the kind. */
export const recordPaymentSchema = documentIdSchema.extend({
  paidOn: date,
  amount: decimal(12, 2),
  exchangeRate: exchangeRate.optional(),
  contactId: z.uuid().nullable().optional(),
  reference: freeText(140).optional(),
  notes: freeText(MAX.text).optional(),
});

export const paymentIdSchema = z.strictObject({ id: z.uuid() });

/** `search_payments`: filters and one page, newest payment first. */
export const searchPaymentsSchema = z
  .strictObject({
    documentId: z.uuid().optional(),
    contactId: z.uuid().optional(),
    direction: z.enum(["in", "out"]).optional(),
    status: z.enum(["active", "void"]).optional(),
    paidFrom: date.optional(),
    paidTo: date.optional(),
    offset: numberInput({ int: true, min: 0, empty: "undefined" }).optional(),
    limit: numberInput({
      int: true,
      min: 1,
      max: MAX.page,
      empty: "undefined",
    }).optional(),
  })
  .refine((v) => !v.paidFrom || !v.paidTo || v.paidFrom <= v.paidTo, {
    message: "date_range",
  });
