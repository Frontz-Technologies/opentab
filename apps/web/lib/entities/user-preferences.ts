import { z } from "zod";

// A form sends "true", "false" or "on" for a checkbox; absent means unchanged.
const flag = z
  .union([z.boolean(), z.enum(["true", "false", "on"])])
  .transform((v) => v === true || v === "true" || v === "on")
  .optional();

/**
 * A patch: a field left out keeps its value. Lengths match the columns of
 * `user_preferences`; any other field in the input is dropped.
 */
export const updateUserPreferencesSchema = z.object({
  locale: z.string().min(1).max(5).optional(),
  dateFormat: z.string().min(1).max(20).optional(),
  numberFormat: z.string().min(1).max(10).optional(),
  notifyInvoicePaid: flag,
  notifyExpenseApproved: flag,
  theme: z.string().min(1).max(20).optional(),
  density: z.string().min(1).max(20).optional(),
});

export const updateProfileSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255),
});
