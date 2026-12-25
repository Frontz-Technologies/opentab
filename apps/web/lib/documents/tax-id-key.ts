import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { normalizeTaxId, ownTaxIdPrefixes } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

/**
 * The tax ID of a document that states its country apart from the number: a
 * bare number of another country gets that country's prefix, so a German
 * 123456789 never equals a Greek one and DE123456789 equals both its bare
 * form with country DE and itself. The organisation's own country adds
 * nothing (bare means "ours"), as `normalizeTaxId` has it. Without a country
 * the key is exactly `partyTaxIdKey`: text that cannot be read stays as
 * written and never matches (see `hasTaxId`). `documentTaxIdKeySql` applies
 * the same steps in SQL to readable text; keep the two in step.
 */
export function documentTaxIdKey(
  raw: string,
  country: string | null | undefined,
  orgCountryCode: string | null | undefined,
): string {
  const id = normalizeTaxId(raw, orgCountryCode);
  if (id === "") return raw.trim();
  if (/^[A-Z]{2}[0-9]/.test(id)) return id;
  const prefix = vatPrefix(country);
  if (!prefix || ownTaxIdPrefixes(orgCountryCode).includes(prefix)) return id;
  return prefix + id;
}

/** The two letters of the country, written before a bare number; null when none is stated. */
function vatPrefix(country: string | null | undefined): string | null {
  const code = country?.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/.test(code)) return null;
  return code;
}

/** SQL of `documentTaxIdKey` over a tax ID column and its country column. */
export function documentTaxIdKeySql(
  column: SQLWrapper,
  countryColumn: SQLWrapper,
  orgCountryCode: string | null | undefined,
): SQL {
  const id = taxIdSql(column, orgCountryCode);
  const prefix = sql`upper(trim(${countryColumn}))`;
  const own = ownTaxIdPrefixes(orgCountryCode);
  const isOwn =
    own.length === 0
      ? sql`false`
      : sql`${prefix} in (${sql.join(
          own.map((p) => sql`${p}`),
          sql`, `,
        )})`;
  return sql`(case
    when ${id} is null or ${id} = '' or ${id} ~ '^[A-Z]{2}[0-9]' then ${id}
    when ${prefix} is null or ${prefix} !~ '^[A-Z]{2}$' or ${isOwn} then ${id}
    else ${prefix} || ${id} end)`;
}
