import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  LOOK_ALIKE_GREEK,
  LOOK_ALIKE_LATIN,
  TAX_ID_GREEK_PREFIX,
  TAX_ID_LABEL,
  TAX_ID_MAX_LENGTH,
  TAX_ID_SEPARATORS,
} from "@/lib/contacts";

/** The text with separators, label and look-alike letters read like `readableTaxText`; NULL when it is not a tax ID. */
export function readableTaxSql(column: SQLWrapper): SQL {
  // Both cases of the look-alike letters: upper() may not know Greek.
  const from = LOOK_ALIKE_GREEK + LOOK_ALIKE_GREEK.toLowerCase();
  const to = LOOK_ALIKE_LATIN + LOOK_ALIKE_LATIN;
  const unlabelled = sql`regexp_replace(regexp_replace(regexp_replace(${column}, ${TAX_ID_SEPARATORS}, '', 'g'), ${TAX_ID_LABEL}, ''), ${TAX_ID_GREEK_PREFIX}, 'EL')`;
  const cleaned = sql`translate(upper(${unlabelled}), ${from}, ${to})`;
  return sql`(case when char_length(${column}) <= ${TAX_ID_MAX_LENGTH} and ${cleaned} ~ '^[A-Z0-9]*[0-9][A-Z0-9]*$' then ${cleaned} end)`;
}
