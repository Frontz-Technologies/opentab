import { z } from "zod";
import { products } from "@opentab/db/schema";
import { decimalInput, optionalDecimalInput } from "./number-input";
import { MOST_AMOUNT } from "./limits";
import { LINE_CATEGORIES } from "./vat-exemption";
import { UNIT_CODES } from "@/lib/books/client";

export { products };

/** The fields shared by create and update, with no defaults: update sends only what changes. */
const productFields = {
  name: z.string().min(1, "Name is required").max(255),
  description: z.string().optional(),
  unitPrice: decimalInput(6, MOST_AMOUNT),
  unitCode: z.enum(UNIT_CODES),
  categoryCode: z.enum(LINE_CATEGORIES),
};

/** A form sends text, an agent a boolean; any other word is an error. */
const flag = z.union([z.boolean(), z.enum(["true", "false", "on", "off"])]);
const isOn = (v: boolean | string) => v === true || v === "true" || v === "on";

export const RATE_CATEGORY_MESSAGE = "product_rate_category";

/** Only S takes a rate above 0; the other categories take 0. No rate fits all. */
export const rateFitsCategory = (
  categoryCode: string,
  rate: string | null | undefined,
) => rate == null || (categoryCode === "S") === Number(rate) > 0;

export const createProductSchema = z
  .strictObject({
    ...productFields,
    description: z.string().optional().default(""),
    // No rate is null, "" (an empty form field) or omitted: never 0.
    rate: optionalDecimalInput(2, 100, undefined).optional(),
    // A missing value means active, as the old form default did.
    active: flag.optional().transform((v) => v === undefined || isOn(v)),
  })
  .refine((p) => rateFitsCategory(p.categoryCode, p.rate), {
    path: ["rate"],
    error: RATE_CATEGORY_MESSAGE,
  });

/** A patch: a field left out keeps its value; `null` or "" clears the VAT rate. */
export const updateProductSchema = z
  .strictObject({
    ...productFields,
    rate: optionalDecimalInput(2, 100, null).optional(),
    active: flag
      .optional()
      .transform((v) => (v === undefined ? undefined : isOn(v))),
  })
  .partial();

export type ProductCreateInput = z.infer<typeof createProductSchema>;
export type ProductUpdateInput = z.infer<typeof updateProductSchema>;
