import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { ownTaxIdPrefixes } from "./normalize-number";

/**
 * `normalizeTaxId` as a SQL expression over a column: the same steps in the
 * same order, so a stored value can be compared with a normalised one. Keep
 * the two in step.
 */
export function taxIdSql(
  column: SQLWrapper,
  orgCountryCode: string | null | undefined,
): SQL {
  const cleaned = sql`upper(regexp_replace(${column}, '[^A-Za-z0-9]', '', 'g'))`;
  const prefixes = ownTaxIdPrefixes(orgCountryCode);
  return prefixes.length === 0
    ? cleaned
    : sql`regexp_replace(${cleaned}, ${`^(${prefixes.join("|")})(?=[0-9])`}, '')`;
}
