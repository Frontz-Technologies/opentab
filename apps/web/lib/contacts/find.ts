import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { contactIdentifiers, contacts } from "@opentab/db/schema";
import { normalizeTaxId } from "@/lib/documents/normalize-number";
import { taxIdSql } from "@/lib/documents/tax-id-sql";
import { VAT_SCHEME } from "./tax-fields";

/**
 * Ids of the contacts of one organisation with this tax ID, written the way
 * the organisation's country writes it (prefix or not). A contact made before
 * identifiers is matched by its old column, the way it always was.
 */
export async function contactIdsByTaxId(
  db: Db,
  orgId: string,
  rawTaxId: string,
  orgCountryCode: string | null | undefined,
): Promise<string[]> {
  const taxId = normalizeTaxId(rawTaxId, orgCountryCode);
  if (!taxId) return [];
  const [byIdentifier, byColumn] = await Promise.all([
    db
      .select({ id: contactIdentifiers.contactId })
      .from(contactIdentifiers)
      .where(
        and(
          eq(contactIdentifiers.orgId, orgId),
          eq(contactIdentifiers.scheme, VAT_SCHEME),
          eq(contactIdentifiers.value, taxId),
        ),
      ),
    db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          sql`${taxIdSql(contacts.vatNumber, orgCountryCode)} = ${taxId}`,
        ),
      ),
  ]);
  return [...new Set([...byIdentifier, ...byColumn].map((r) => r.id))];
}
