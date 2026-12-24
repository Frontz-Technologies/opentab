import { db } from "@/lib/db";
import { contacts, organisations } from "@opentab/db/schema";
import { eq, and, or, ilike, inArray, isNull } from "drizzle-orm";
import { contactIdsByTaxId } from "@/lib/contacts";

interface SupplierMatch {
  contactId: string;
  displayName: string;
  confidence: "exact_vat" | "fuzzy_name";
}

export async function matchSupplier(
  orgId: string,
  vatNumber: string | null,
  name: string | null,
  /** The issuer's country when known: a contact in another country is not the same taxpayer. */
  issuerCountry?: string | null,
): Promise<SupplierMatch | null> {
  // Exact VAT match first
  const [org] = vatNumber
    ? await db
        .select({ countryCode: organisations.countryCode })
        .from(organisations)
        .where(eq(organisations.id, orgId))
    : [];
  const ids = vatNumber
    ? await contactIdsByTaxId(db, orgId, vatNumber, org?.countryCode)
    : [];
  if (ids.length > 0) {
    const [match] = await db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          inArray(contacts.id, ids),
          issuerCountry
            ? or(
                isNull(contacts.countryCode),
                eq(contacts.countryCode, issuerCountry),
              )
            : undefined,
          or(eq(contacts.type, "supplier"), eq(contacts.type, "both")),
        ),
      )
      .limit(1);

    if (match) {
      return {
        contactId: match.id,
        displayName: match.displayName,
        confidence: "exact_vat",
      };
    }
  }

  // Fuzzy name match
  if (name && name.length >= 3) {
    const [match] = await db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          or(eq(contacts.type, "supplier"), eq(contacts.type, "both")),
          or(
            ilike(contacts.displayName, `%${name}%`),
            ilike(contacts.company, `%${name}%`),
          ),
        ),
      )
      .limit(1);

    if (match) {
      return {
        contactId: match.id,
        displayName: match.displayName,
        confidence: "fuzzy_name",
      };
    }
  }

  return null;
}
