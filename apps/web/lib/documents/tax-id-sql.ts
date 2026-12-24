import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  LOOK_ALIKE_GREEK,
  LOOK_ALIKE_LATIN,
  TAX_ID_SEPARATORS,
} from "@/lib/contacts";
import { ownTaxIdPrefixes } from "./normalize-number";

/**
 * Mirrors normalizeTaxId's steps in the same order so stored values compare
 * with normalised ones. Text that cannot be read is NULL, which equals
 * nothing. Keep the two in step.
 */
export function taxIdSql(
  column: SQLWrapper,
  orgCountryCode: string | null | undefined,
): SQL {
  // Both cases of the look-alike letters: upper() may not know Greek.
  const from = LOOK_ALIKE_GREEK + LOOK_ALIKE_GREEK.toLowerCase();
  const to = LOOK_ALIKE_LATIN + LOOK_ALIKE_LATIN;
  const cleaned = sql`regexp_replace(translate(upper(${column}), ${from}, ${to}), ${TAX_ID_SEPARATORS}, '', 'g')`;
  const prefixes = ownTaxIdPrefixes(orgCountryCode);
  const stripped =
    prefixes.length === 0
      ? cleaned
      : sql`regexp_replace(${cleaned}, ${`^(${prefixes.join("|")})(?=[0-9])`}, '')`;
  return sql`(case when ${cleaned} ~ '^[A-Z0-9]*[0-9][A-Z0-9]*$' then ${stripped} end)`;
}
