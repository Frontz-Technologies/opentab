import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { quoted, UNIT_CODES } from "../rules";

/** A unit the books know; lines and products take the same. */
export const unitCodeValid = (column: SQLWrapper) =>
  sql`${column} is null or ${column} in (${sql.raw(quoted(UNIT_CODES))})`;

/** `column IN (...)` for a check constraint, from the constants the code uses. */
export function oneOf(
  column: SQLWrapper,
  values: Record<string, string | number>,
): SQL {
  const list = Object.values(values).map((v) =>
    typeof v === "string" ? `'${v}'` : v,
  );
  return sql`${column} IN (${sql.raw(list.join(", "))})`;
}
