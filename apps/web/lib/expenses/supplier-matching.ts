import type { Db } from "@opentab/db";
import { contactIdentifiers as ci, contacts } from "@opentab/db/schema";
import { eq, and, or, ilike, inArray, asc, isNull } from "drizzle-orm";
import {
  canonicalTaxId,
  contactIdsByTaxId,
  organisationCountry,
  VAT_SCHEME,
} from "@/lib/contacts";

interface SupplierMatch {
  contactId: string;
  displayName: string;
  confidence: "exact_vat" | "fuzzy_name";
}

export async function matchSupplier(
  db: Db,
  orgId: string,
  vatNumber: string | null,
  name: string | null,
  /** The issuer's country when known: a contact in another country is not the same taxpayer. */
  issuerCountry?: string | null,
): Promise<SupplierMatch | null> {
  // Exact VAT match first
  const orgCountry = vatNumber ? await organisationCountry(db, orgId) : null;
  const ids = vatNumber
    ? await contactIdsByTaxId(db, orgId, vatNumber, orgCountry, issuerCountry)
    : [];
  if (ids.length > 0) {
    const [match] = await db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          inArray(contacts.id, ids),
          or(eq(contacts.type, "supplier"), eq(contacts.type, "both")),
        ),
      )
      .orderBy(asc(contacts.createdAt), asc(contacts.id))
      .limit(1);

    if (match) {
      return {
        contactId: match.id,
        displayName: match.displayName,
        confidence: "exact_vat",
      };
    }
  }

  // A name suggests a supplier only when the tax ID agrees: with one stated,
  // a contact with another tax ID is another taxpayer, and a stated text that
  // cannot be read suggests nothing.
  const stated = vatNumber?.trim()
    ? canonicalTaxId(vatNumber, issuerCountry, orgCountry)
    : null;
  if (vatNumber?.trim() && !stated) return null;

  // Fuzzy name match
  if (name && name.length >= 3) {
    const [match] = await db
      .select({ id: contacts.id, displayName: contacts.displayName })
      .from(contacts)
      .leftJoin(
        ci,
        and(eq(ci.contactId, contacts.id), eq(ci.scheme, VAT_SCHEME)),
      )
      .where(
        and(
          eq(contacts.orgId, orgId),
          stated
            ? or(
                isNull(ci.value),
                and(
                  eq(ci.value, stated.number),
                  stated.country
                    ? or(
                        isNull(ci.countryCode),
                        eq(ci.countryCode, stated.country),
                      )
                    : undefined,
                ),
              )
            : undefined,
          or(eq(contacts.type, "supplier"), eq(contacts.type, "both")),
          or(
            ilike(contacts.displayName, `%${name}%`),
            ilike(contacts.company, `%${name}%`),
          ),
        ),
      )
      .orderBy(asc(contacts.createdAt), asc(contacts.id))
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
