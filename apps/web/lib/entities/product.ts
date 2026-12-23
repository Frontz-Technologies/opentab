import { z } from "zod";
import { products } from "@opentab/db/schema";
import { NUMBER_INVALID_MESSAGE, numberInput } from "./number-input";

export { products };

/** The fields shared by create and update, with no defaults: update sends only what changes. */
const productFields = {
  name: z.string().min(1, "Name is required").max(255),
  description: z.string().optional(),
  unitPrice: numberInput.pipe(z.number().min(0, "Price must be non-negative")),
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

const isOn = (v: string) => v === "true" || v === "on";

const vatRate = numberInput.pipe(z.number().min(0).max(100));

// No rate is null, "" (an empty form field) or omitted: never 0.
const noRate = z.union([z.null(), z.literal("")]);

export const createProductSchema = z.object({
  ...productFields,
  description: z.string().optional().default(""),
  vatRate: z
    .union([noRate.transform(() => undefined), vatRate], {
      error: NUMBER_INVALID_MESSAGE,
    })
    .optional(),
  // A missing value means active, as the old form default did.
  active: z
    .string()
    .optional()
    .transform((v) => v === undefined || isOn(v)),
});

/** A patch: a field left out keeps its value; `null` or "" clears the VAT rate. */
export const updateProductSchema = z
  .object({
    ...productFields,
    vatRate: z
      .union([noRate.transform(() => null), vatRate], {
        error: NUMBER_INVALID_MESSAGE,
      })
      .optional(),
    active: z
      .string()
      .optional()
      .transform((v) => (v === undefined ? undefined : isOn(v))),
  })
  .partial();

export type ProductCreateInput = z.infer<typeof createProductSchema>;
export type ProductUpdateInput = z.infer<typeof updateProductSchema>;
