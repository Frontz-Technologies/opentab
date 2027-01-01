import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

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
