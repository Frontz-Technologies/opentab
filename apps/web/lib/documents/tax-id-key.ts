import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { normalizeTaxId, ownTaxIdPrefixes } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

/**
 * The tax ID of a document that states its country apart from the number: a
 * bare number of another country gets that country's prefix, so a German
 * 123456789 never equals a Greek one and DE123456789 equals both its bare
 * form with country DE and itself. The organisation's own country adds
 * nothing (bare means "ours"), as `normalizeTaxId` has it. Greece is written
 * EL. `documentTaxIdKeySql` applies the same steps in SQL; keep the two in step.
 */
export function documentTaxIdKey(
  raw: string,
  country: string | null | undefined,
  orgCountryCode: string | null | undefined,
): string {
  const id = normalizeTaxId(raw, orgCountryCode).replace(/^GR(?=[0-9])/, "EL");
  if (id === "" || /^[A-Z]{2}[0-9]/.test(id)) return id;
  const prefix = vatPrefix(country);
  if (!prefix || ownTaxIdPrefixes(orgCountryCode).includes(prefix)) return id;
  return prefix + id;
}

/** The two letters a country writes before a VAT number (EL for Greece); null when none is stated. */
function vatPrefix(country: string | null | undefined): string | null {
  const code = country?.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/.test(code)) return null;
  return code === "GR" ? "EL" : code;
}

/** SQL of `documentTaxIdKey` over a tax ID column and its country column. */
export function documentTaxIdKeySql(
  column: SQLWrapper,
  countryColumn: SQLWrapper,
  orgCountryCode: string | null | undefined,
): SQL {
  const id = sql`regexp_replace(${taxIdSql(column, orgCountryCode)}, '^GR(?=[0-9])', 'EL')`;
  const country = sql`upper(trim(${countryColumn}))`;
  const prefix = sql`(case when ${country} = 'GR' then 'EL' else ${country} end)`;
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
    when ${country} !~ '^[A-Z]{2}$' or ${isOwn} then ${id}
    else ${prefix} || ${id} end)`;
}
