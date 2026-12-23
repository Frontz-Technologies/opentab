import { z } from "zod";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";

// A form sends "" for an empty field: for text that clears the stored value.
const text = (max: number) => z.string().max(max).optional();

/** A patch: a field left out keeps its value; "" clears the text fields. */
export const updateCompanySettingsSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  defaultCurrency: z
    .enum(SUPPORTED_CURRENCY_CODES as unknown as [string, ...string[]])
    .optional(),
  fiscalYearStart: z.coerce.number().int().min(1).max(12).optional(),
  taxId: text(50),
  taxAuthority: text(255),
  country: text(2),
  addressLine1: text(255),
  addressLine2: text(255),
  city: text(100),
  postalCode: text(20),
  region: text(100),
  phone: text(50),
  email: z.union([z.literal(""), z.string().email().max(255)]).optional(),
});

/**
 * The tax profile of the organisation. A tax setting, so only the web R3
 * capability takes it; the company schema drops these fields.
 */
export const updateTaxProfileSchema = z.object({
  vatStatus: z.enum(["auto", "yes", "no"]).optional(),
  vatPeriod: z.enum(["unset", "monthly", "quarterly"]).optional(),
  entityType: z
    .enum(["unset", "freelancer", "oe", "ee", "ike", "epe", "ae"])
    .optional(),
  efkaCategory: z.enum(["unset", "1", "2", "3", "4", "5", "6"]).optional(),
  firstYear: z.enum(["unset", "yes", "no"]).optional(),
});

export const updateProfileSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255),
});
