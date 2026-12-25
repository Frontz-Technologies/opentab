import { z } from "zod";
import { metaSchema } from "./meta";

/** Fixed text on every answer, so a model cannot present the figure as advice. */
export const STATEMENT =
  "Rough planning estimate, not tax advice. It uses tax rules that have not been reviewed by an accountant, and only what is recorded in OpenTab. Check it with your accountant before you move money.";

export const inputSchema = z.strictObject({});

const scenario = z.object({
  /** The revenue and expenses this scenario taxes. */
  revenue: z.number(),
  expenses: z.number(),
  taxableIncome: z.number(),
  incomeTaxForYear: z.number(),
  brackets: z.array(
    z.object({
      from: z.number(),
      to: z.number(),
      rate: z.number(),
      tax: z.number(),
    }),
  ),
  /** EFKA for the months counted (efkaMonths), not always a full year. */
  efkaForYear: z.number(),
  /** Monthly contributions counted: months begun so far, or 12. */
  efkaMonths: z.number().int().min(1).max(12),
  efkaMonthly: z.number(),
  /** Next year's advance on this year's tax. Also part of setAsideNow. */
  advanceDueNextYear: z.number(),
  /** incomeTaxForYear + advanceDueNextYear + efkaForYear (the EFKA of efkaMonths). */
  setAsideNow: z.number(),
});

export const outputSchema = z.object({
  status: z.enum([
    "ok",
    "needs_settings",
    "entity_not_supported",
    "rules_not_available",
    "currency_not_supported",
    "unsupported_country",
  ]),
  isEstimate: z.literal(true),
  statement: z.literal(STATEMENT),
  /** Why there are no tax amounts; null when status is ok. */
  note: z.string().nullable(),
  /** Calendar year of the user's today. */
  taxYear: z.number().int(),
  currency: z.string().length(3),
  rules: z.object({
    year: z.number().int().nullable(),
    /** True when the rules are from an earlier year than taxYear. */
    fallback: z.boolean(),
    reviewStatus: z.enum(["unreviewed", "reviewed"]).nullable(),
    reviewedOn: z.iso.date().nullable(),
  }),
  settings: z.object({
    entityType: z.string().nullable(),
    efkaCategory: z.number().int().nullable(),
    businessStartYear: z.number().int().nullable(),
    formedByConversionOrMerger: z.boolean().nullable(),
  }),
  /** Settings the user still has to fill in (only with needs_settings). */
  missingSettings: z.array(z.enum(["entityType", "efkaCategory"])),
  yearToDate: z.object({
    from: z.iso.date(),
    to: z.iso.date(),
    revenue: z.number(),
    expenses: z.number(),
    profit: z.number(),
    invoiceCount: z.number().int(),
    expenseCount: z.number().int(),
  }),
  scenarios: z
    .object({
      yearToDate: scenario,
      /** Null early in the year: one invoice would be scaled up too far. */
      annualised: scenario.nullable(),
      annualisedUnavailable: z.literal("too_early_in_year").nullable(),
    })
    .nullable(),
  meta: metaSchema,
});
