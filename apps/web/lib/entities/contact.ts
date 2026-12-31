import { z } from "zod";
import { contacts } from "@opentab/db/schema";
import { numberInput } from "./number-input";

export { contacts };

/** The fields shared by create and update, with no defaults: update sends only what changes. */
const contactFields = {
  type: z.enum(["client", "supplier", "both"]),
  classification: z.enum(["individual", "business", "government"]),
  company: z.string().max(255),
  firstName: z.string().max(255),
  lastName: z.string().max(255),
  email: z.string().email().max(255).or(z.literal("")),
  phone: z.string().max(50),
  vatNumber: z.string().max(50),
  countryCode: z
    .string()
    .regex(
      /^([A-Za-z]{2})?$/,
      "Use a two-letter country code, or leave it empty.",
    ),
  taxOffice: z.string().max(255),
  addressLine1: z.string().max(255),
  addressLine2: z.string().max(255),
  city: z.string().max(100),
  postalCode: z.string().max(20),
  region: z.string().max(100),
  defaultCurrency: z.string().max(3),
  defaultLanguage: z.string().max(5),
  notes: z.string(),
  arGemi: z.string().max(20),
};

const orEmpty = (field: z.ZodString) => field.optional().default("");

// No terms is null, "" (an empty form field) or omitted: never 0.
const paymentTerms = <E extends "undefined" | "null">(empty: E) =>
  numberInput({ min: 0, max: 365, int: true, empty });

/**
 * Stable reason code for a contact with no name. It is the issue message, so
 * agents get a fixed value and forms translate it (`capability-error.ts`).
 */
export const CONTACT_NAME_MESSAGE = "contact_name_required";

/** A contact needs a company or a person's name. Create and update use the same check. */
export function hasContactName(d: {
  company?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): boolean {
  return Boolean(d.company || d.firstName || d.lastName);
}

export const createContactSchema = z
  .strictObject({
    type: contactFields.type,
    classification: contactFields.classification,
    company: orEmpty(contactFields.company),
    firstName: orEmpty(contactFields.firstName),
    lastName: orEmpty(contactFields.lastName),
    email: contactFields.email.optional(),
    phone: orEmpty(contactFields.phone),
    vatNumber: orEmpty(contactFields.vatNumber),
    countryCode: orEmpty(contactFields.countryCode),
    taxOffice: orEmpty(contactFields.taxOffice),
    addressLine1: orEmpty(contactFields.addressLine1),
    addressLine2: orEmpty(contactFields.addressLine2),
    city: orEmpty(contactFields.city),
    postalCode: orEmpty(contactFields.postalCode),
    region: orEmpty(contactFields.region),
    defaultCurrency: orEmpty(contactFields.defaultCurrency),
    defaultLanguage: orEmpty(contactFields.defaultLanguage),
    defaultPaymentTerms: paymentTerms("undefined").optional(),
    notes: orEmpty(contactFields.notes),
    arGemi: contactFields.arGemi.optional().or(z.literal("")),
  })
  .refine(hasContactName, { message: CONTACT_NAME_MESSAGE, path: ["company"] });

/**
 * A patch: a field left out keeps its value; "" clears a text field and `null`
 * or "" clears the payment terms. The name check needs the stored row, so the
 * capability runs `hasContactName` on the merged contact.
 */
export const updateContactSchema = z
  .strictObject({
    ...contactFields,
    defaultPaymentTerms: paymentTerms("null").optional(),
  })
  .partial();

export type ContactCreateInput = z.infer<typeof createContactSchema>;
export type ContactUpdateInput = z.infer<typeof updateContactSchema>;

/** A text of at most `max` characters; the refusal carries a code the screen words. */
const bounded = (max: number) => z.string().max(max, "text_too_long");

/** The quick create of a supplier from an expense: every field is bounded. */
export const quickCreateSupplierSchema = z.object({
  supplierName: z
    .string()
    .trim()
    .min(1, "contact_name_required")
    .max(255, "text_too_long"),
  supplierVat: bounded(50),
  address: bounded(255).optional(),
  city: bounded(100).optional(),
  postalCode: bounded(20).optional(),
  taxOffice: bounded(255).optional(),
});
