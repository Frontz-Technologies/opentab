import { z } from "zod";

/**
 * The fields a user can change in their preferences. Any other field in the
 * input is dropped. Lengths match the columns of `user_preferences`.
 */
export const updateUserPreferencesSchema = z.object({
  locale: z.string().max(5).optional(),
  dateFormat: z.string().max(20).optional(),
  numberFormat: z.string().max(10).optional(),
  notifyInvoicePaid: z.boolean().optional(),
  notifyExpenseApproved: z.boolean().optional(),
  theme: z.string().max(20).optional(),
  density: z.string().max(20).optional(),
});

export type UpdateUserPreferencesInput = z.infer<
  typeof updateUserPreferencesSchema
>;
