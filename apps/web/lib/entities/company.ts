import { z } from "zod";
import { COUNTRY_CODES } from "@/lib/geo";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
import { timeZoneSchema } from "./time-zone";

/** Where the company is: its country, books currency and time zone. */
export const companyChoiceSchema = z.object({
  country: z.enum(COUNTRY_CODES),
  currency: z.enum(SUPPORTED_CURRENCY_CODES),
  timeZone: timeZoneSchema,
});

/** A new company: those choices plus its name. */
export const createCompanySchema = companyChoiceSchema.extend({
  name: z.string().trim().min(1).max(255),
});
