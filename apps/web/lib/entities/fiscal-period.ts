import { z } from "zod";

/** The dates of a period to close. Both ends are inside the period. */
export const createFiscalPeriodSchema = z
  .object({ startsOn: z.iso.date(), endsOn: z.iso.date() })
  .refine((v) => v.endsOn >= v.startsOn, {
    path: ["endsOn"],
    message: "period_range",
  });
