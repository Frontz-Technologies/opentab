import { z } from "zod";
import { COUNTRY_CODES } from "@/lib/country/iso-codes";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";

/** Where the company is: any ISO country, any supported currency. */
export const companyChoiceSchema = z.object({
  country: z.enum(COUNTRY_CODES),
  currency: z.enum(SUPPORTED_CURRENCY_CODES),
});

/** A new company: the country/currency choice plus its name. */
export const createCompanySchema = companyChoiceSchema.extend({
  name: z.string().trim().min(1).max(255),
});

export type CompanyChoice = z.infer<typeof companyChoiceSchema>;
export type CreateCompanyInput = z.infer<typeof createCompanySchema>;
