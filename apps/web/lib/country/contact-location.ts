import { and, eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { db } from "@/lib/db";

export interface ContactLocation {
  countryCode: string | null;
  postalCode: string | null;
  city: string | null;
}

const EMPTY_LOCATION: ContactLocation = {
  countryCode: null,
  postalCode: null,
  city: null,
};

/**
 * Reads the client's country, postal code and city from the live contact.
 * Invoices and credit notes snapshot name, VAT number and address text but
 * not the country, so plugins that must report the client's country read it
 * here. Scoped by orgId: a contactId from another org yields no location.
 */
export async function loadContactLocation(
  orgId: string,
  contactId: string,
): Promise<ContactLocation> {
  const [row] = await db
    .select({
      countryCode: contacts.countryCode,
      postalCode: contacts.postalCode,
      city: contacts.city,
    })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
  return row ?? EMPTY_LOCATION;
}
