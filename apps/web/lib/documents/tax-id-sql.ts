import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { ownTaxIdPrefixes } from "./normalize-number";

/**
 * Mirrors normalizeTaxId's steps in the same order so stored values compare
 * with normalised ones. Keep the two in step.
 */
export function taxIdSql(
  column: SQLWrapper,
  orgCountryCode: string | null | undefined,
): SQL {
  const cleaned = sql`upper(regexp_replace(${column}, '[^A-Za-z0-9]', '', 'g'))`;
  const prefixes = ownTaxIdPrefixes(orgCountryCode);
  return prefixes.length === 0
    ? cleaned
    : sql`regexp_replace(${cleaned}, ${`^(${prefixes.join("|")})(?=[A-Z]?[0-9])`}, '')`;
}
