import type { Db } from "@opentab/db";
import { contacts, organisations } from "@opentab/db/schema";
import { eq, and, or, ilike, asc, isNull } from "drizzle-orm";
import { canonicalTaxId } from "@/lib/contacts";
import { normalizeTaxId, taxIdSql } from "@/lib/documents";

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
): Promise<SupplierMatch | null> {
  // Exact VAT match first
  if (vatNumber) {
    const [match] = await db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          eq(contacts.vatNumber, vatNumber),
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
  const stated = vatNumber?.trim() ?? "";
  const [org] = stated
    ? await db
        .select({ countryCode: organisations.countryCode })
        .from(organisations)
        .where(eq(organisations.id, orgId))
    : [];
  if (stated && !canonicalTaxId(stated, null, org?.countryCode)) return null;

  // Fuzzy name match
  if (name && name.length >= 3) {
    const [match] = await db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          stated
            ? or(
                isNull(contacts.vatNumber),
                eq(
                  taxIdSql(contacts.vatNumber, org?.countryCode),
                  normalizeTaxId(stated, org?.countryCode),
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
