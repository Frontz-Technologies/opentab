import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/** A UN/ECE rec 20 unit the books know; lines and products take the same. */
export const unitCodeValid = (column: SQLWrapper) =>
  sql`${column} is null or ${column} in ('C62','HUR','DAY','E48','MON','KGM','LTR','MTR','KMT','MTK')`;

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
