import { z } from "zod";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
import { COUNTRY_CODES } from "@/lib/country/iso-codes";
import { numberInput } from "./number-input";

// A form sends "" for an empty field: for text that clears the stored value.
const text = (max: number) => z.string().max(max).optional();

/** Stable reason: a business start year after the current year. */
export const START_YEAR_IN_FUTURE_MESSAGE = "start_year_in_future";

/** Stable reason: a company update that names no field it can change. */
export const NO_COMPANY_FIELDS_MESSAGE = "no_company_fields";

const companyFields = z.object({
  name: z.string().min(1).max(255).optional(),
  addressLine1: text(255),
  addressLine2: text(255),
  city: text(100),
  postalCode: text(20),
  region: text(100),
  phone: text(50),
  email: z.union([z.literal(""), z.string().email().max(255)]).optional(),
});

/**
 * Company details with no tax meaning, and no currency or fiscal year (those
 * are web only). A patch: a field left out keeps its value; "" clears the text
 * fields. The input is strict: any other field (tax, currency, unknown) is
 * refused and named in the issue, never dropped with ok:true. A call with no
 * field is refused too.
 */
export const updateCompanySettingsSchema = companyFields
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    error: NO_COMPANY_FIELDS_MESSAGE,
  });

/**
 * The whole organisation form: the company details, the base currency and
 * fiscal year, and the tax settings (tax id and office, country, VAT status
 * and period, tax profile). Only the web R3 capability takes these; the
 * company schema drops them.
 */
export const updateOrganisationSettingsSchema = companyFields.extend({
  defaultCurrency: z
    .enum(SUPPORTED_CURRENCY_CODES as unknown as [string, ...string[]])
    .optional(),
  fiscalYearStart: numberInput({ min: 1, max: 12, int: true }).optional(),
  taxId: text(50),
  taxAuthority: text(255),
  country: z.enum(COUNTRY_CODES).optional(),
  vatStatus: z.enum(["auto", "yes", "no"]).optional(),
  vatPeriod: z.enum(["unset", "monthly", "quarterly"]).optional(),
  entityType: z
    .enum(["unset", "freelancer", "oe", "ee", "ike", "epe", "ae"])
    .optional(),
  efkaCategory: z.enum(["unset", "1", "2", "3", "4", "5", "6"]).optional(),
  // "" or null clears the year; a missing field leaves it alone.
  businessStartYear: numberInput({ int: true, min: 1900, empty: "null" })
    .refine((y) => y === null || y <= new Date().getUTCFullYear(), {
      error: START_YEAR_IN_FUTURE_MESSAGE,
    })
    .optional(),
  formedByConversionOrMerger: z.enum(["no", "yes"]).optional(),
});

/** Stable reason: a blank profile name. Forms translate it. */
export const NAME_REQUIRED_MESSAGE = "name_required";

export const updateProfileSchema = z.object({
  name: z.string().trim().min(1, NAME_REQUIRED_MESSAGE).max(255),
});
