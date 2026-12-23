import { z } from "zod";
import { products } from "@opentab/db/schema";

export { products };

/** The fields shared by create and update, with no defaults: update sends only what changes. */
const productFields = {
  name: z.string().min(1, "Name is required").max(255),
  description: z.string().optional(),
  unitPrice: z.coerce.number().min(0, "Price must be non-negative"),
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

// A form sends "" for an empty field: that is no value, not 0.
const vatRate = z.coerce.number().min(0).max(100);

export const createProductSchema = z.object({
  ...productFields,
  description: z.string().optional().default(""),
  vatRate: z
    .union([z.literal("").transform(() => undefined), vatRate])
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
      .union([z.null(), z.literal("").transform(() => null), vatRate])
      .optional(),
    active: z
      .string()
      .optional()
      .transform((v) => (v === undefined ? undefined : isOn(v))),
  })
  .partial();

export type ProductCreateInput = z.infer<typeof createProductSchema>;
export type ProductUpdateInput = z.infer<typeof updateProductSchema>;
