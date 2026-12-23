import { z } from "zod";
import { NUMBER_FORMATS } from "@/lib/validation/money";

// The choices the settings forms offer. Stored rows may hold older values, so
// reads stay plain strings; only a write is limited to these.
export const LOCALES = ["en", "el", "es"] as const;
export const DATE_FORMATS = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"] as const;
export const THEMES = ["dark", "light", "system"] as const;
export const DENSITIES = ["comfortable", "compact"] as const;

// A form sends "true", "false", "on" or "" for a checkbox; absent means unchanged.
const flag = z
  .union([z.boolean(), z.enum(["true", "false", "on", ""])])
  .transform((v) => v === true || v === "true" || v === "on")
  .optional();

/**
 * A patch: a field left out keeps its value. Values are the choices above; any other field in the input is dropped.
 */
export const updateUserPreferencesSchema = z.object({
  locale: z.enum(LOCALES).optional(),
  dateFormat: z.enum(DATE_FORMATS).optional(),
  numberFormat: z.enum(NUMBER_FORMATS as [string, ...string[]]).optional(),
  notifyInvoicePaid: flag,
  notifyExpenseApproved: flag,
  theme: z.enum(THEMES).optional(),
  density: z.enum(DENSITIES).optional(),
});
