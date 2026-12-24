import { z } from "zod";
import type { Kind } from "@/lib/books";
import { NUMBER_INVALID_MESSAGE } from "./number-input";

/**
 * Input of the document capabilities, one strict set per kind: a field the
 * kind does not take is refused, amounts are decimal strings, dates are real
 * calendar dates and blank text is null. Document rules live in lib/books.
 * A document holds at most 1,000 lines (the books refuse more, also for an
 * import); a page of search results at most 50 documents. What `get` returns
 * for a line goes back unchanged: its read-only keys are accepted and ignored,
 * and null stands for "none".
 */
const MAX = { lines: 1000, taxes: 5, text: 4000, page: 50, reason: 500 };

const DOCUMENT_TEXT_MESSAGE = "text_invalid";

const text = (max: number) =>
  z
    .string()
    .max(max, { error: DOCUMENT_TEXT_MESSAGE })
    .transform((s) => (s.trim() === "" ? null : s.trim()));
const nullableText = (max: number) => text(max).nullable();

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

const taxType = z.enum(["vat", "withholding", "stamp_duty", "fee", "other"]);
const code = (re: RegExp) => z.string().regex(re);
const categoryCode = code(/^[A-Z]{1,2}$/)
  .nullable()
  .default(null);

const documentTaxSchema = z
  .strictObject({
    taxType,
    categoryCode,
    rate: rate.nullable().default(null),
    exemptionReasonCode: z.string().max(30).nullable().optional(),
    exemptionReasonText: nullableText(MAX.text).optional(),
    /** Echoed by `get`; the amount is always computed. */
    amount: z.string().optional(),
    baseAmount: z.string().optional(),
  })
  .transform(({ amount: _amount, baseAmount: _base, ...tax }) => tax);

const documentLineSchema = z.strictObject({
  name: z
    .string()
    .max(255)
    .refine((s) => s.trim() !== "", { error: DOCUMENT_TEXT_MESSAGE }),
  description: nullableText(MAX.text).optional(),
  productId: z.uuid().nullable().optional(),
  unitCode: code(/^[A-Z0-9]{2,3}$/)
    .nullable()
    .optional(),
  quantity: decimal(8, 4),
  unitPrice: decimal(10, 6),
  /** Required: `[]` says the line carries no tax. */
  taxes: z.array(documentTaxSchema).max(MAX.taxes),
  /** Echoed by `get`, ignored. */
  id: z.uuid().optional(),
  position: z.unknown().optional(),
  netAmount: z.string().optional(),
});

const lines = z.array(documentLineSchema).max(MAX.lines);

const documentNumber = z
  .string()
  .max(100)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ./_#-]*$/u, {
    error: "number_format_invalid",
  });

const headerFields = {
  contactId: z.uuid().nullable().optional(),
  counterpartyName: nullableText(255).optional(),
  counterpartyTaxId: nullableText(50).optional(),
  counterpartyCountry: code(/^[A-Z]{2}$/)
    .nullable()
    .optional(),
  seriesId: z.uuid().optional(),
  number: documentNumber.optional(),
  issueDate: date.optional(),
  dueDate: date.nullable().optional(),
  validUntil: date.nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  currencyCode: code(/^[A-Z]{3}$/).optional(),
  exchangeRate: exchangeRate.optional(),
  pricesIncludeTax: z.boolean().optional(),
  notes: nullableText(MAX.text).optional(),
  terms: nullableText(MAX.text).optional(),
  internalNotes: nullableText(MAX.text).optional(),
  reason: nullableText(100).optional(),
  reasonNote: nullableText(MAX.text).optional(),
};

type HeaderKey = keyof typeof headerFields;

const PURCHASE: readonly Kind[] = ["bill", "supplier_credit"];
const TAKES: Partial<Record<HeaderKey, readonly Kind[]>> = {
  dueDate: ["invoice", "debit_note", "bill"],
  validUntil: ["proforma", "quote"],
  reason: ["credit_note", "supplier_credit"],
  reasonNote: ["credit_note", "supplier_credit"],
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

/** A due date or a validity date is not before the issue date, when both are sent. */
function checkDateOrder(input: object, ctx: z.RefinementCtx): void {
  const d = input as Record<string, string | null | undefined>;
  const rules = [
    ["dueDate", "due_before_issue"],
    ["validUntil", "valid_until_before_issue"],
  ];
  for (const [key, message] of rules) {
    if (d.issueDate && d[key] && d[key] < d.issueDate) {
      ctx.addIssue({ code: "custom", path: [key], message });
    }
  }
}

const createShape = z.strictObject({
  ...headerFields,
  issueDate: date,
  currencyCode: code(/^[A-Z]{3}$/),
  lines,
});
const updateShape = z.strictObject({
  id: z.uuid(),
  ...headerFields,
  lines: lines.optional(),
});

/** Create: a sale needs its contact, a purchase a contact or a name; quote and credit note need their own date and reason. */
export function createDocumentSchema(kind: Kind) {
  const needs: Record<string, z.ZodType> = {};
  if (kind === "quote") needs.validUntil = date;
  if (kind === "credit_note")
    needs.reason = text(100).refine((r) => r !== null);
  return createShape
    .omit(notTaken(kind) as never)
    .extend(needs)
    .superRefine((d, ctx) => {
      checkDateOrder(d, ctx);
      const named = PURCHASE.includes(kind)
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
    .omit({ ...notTaken(kind), seriesId: true, number: true } as never)
    .superRefine((d, ctx) => {
      checkDateOrder(d, ctx);
      if (Object.keys(d).length <= 1) {
        ctx.addIssue({ code: "custom", message: "nothing_to_change" });
      }
    }) as unknown as typeof updateShape;
}

/** `search`: filters and one page; `cursor` is the `nextCursor` of the page before. */
export const searchDocumentsSchema = z.strictObject({
  query: z.string().max(100).optional(),
  status: z.string().max(20).optional(),
  contactId: z.uuid().optional(),
  from: date.optional(),
  to: date.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(MAX.page).optional(),
});

export const documentIdSchema = z.strictObject({ id: z.uuid() });

/** `void`: why the document is void, kept on it. */
export const voidDocumentSchema = documentIdSchema.extend({
  reason: nullableText(MAX.reason).optional(),
});

/** `get`: a page of the lines. The web gets all of them by default, an agent or MCP the first 100. */
export const getDocumentSchema = documentIdSchema.extend({
  lineOffset: z.number().int().min(0).optional(),
  lineLimit: z.number().int().min(1).max(MAX.lines).optional(),
});
