import { z } from "zod";
import { products } from "@opentab/db/schema";
import { numberInput } from "./number-input";
import { MOST_UNIT_PRICE } from "./limits";

export { products };

/** The fields shared by create and update, with no defaults: update sends only what changes. */
const productFields = {
  name: z.string().min(1, "Name is required").max(255),
  description: z.string().optional(),
  unitPrice: numberInput({ min: 0, max: MOST_UNIT_PRICE }),
  unit: z.enum(["item", "hour", "day", "service", "kg", "unit"]),
  taxCategory: z.enum([
    "standard",
    "reduced",
    "super_reduced",
    "zero_rated",
    "exempt",
    "reverse_charge",
  ]),
};

/** A form sends text, an agent a boolean; any other word is an error. */
const flag = z.union([z.boolean(), z.enum(["true", "false", "on", "off"])]);
const isOn = (v: boolean | string) => v === true || v === "true" || v === "on";

// No rate is null, "" (an empty form field) or omitted: never 0.
const vatRate = <E extends "undefined" | "null">(empty: E) =>
  numberInput({ min: 0, max: 100, empty });

export const createProductSchema = z.strictObject({
  ...productFields,
  description: z.string().optional().default(""),
  vatRate: vatRate("undefined").optional(),
  // A missing value means active, as the old form default did.
  active: flag.optional().transform((v) => v === undefined || isOn(v)),
});

/** A patch: a field left out keeps its value; `null` or "" clears the VAT rate. */
export const updateProductSchema = z
  .strictObject({
    ...productFields,
    vatRate: vatRate("null").optional(),
    active: flag
      .optional()
      .transform((v) => (v === undefined ? undefined : isOn(v))),
  })
  .partial();

export type ProductCreateInput = z.infer<typeof createProductSchema>;
export type ProductUpdateInput = z.infer<typeof updateProductSchema>;
