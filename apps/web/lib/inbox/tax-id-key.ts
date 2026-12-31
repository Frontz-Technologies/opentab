import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { canonicalTaxId, isoCountry } from "@/lib/contacts";
import { EU_COUNTRY_CODES } from "@/lib/utils";
import { readableTaxSql } from "./tax-id-sql";

/**
 * The one key a tax ID has when documents are compared, for purchases and
 * sales alike: the bare number with its country's prefix (EL for GR), except
 * for the organisation's own country, where it stays bare. A number without a
 * stated country is read as the organisation's own. The prefix is read from
 * the text first, so ATU12345678 with AT and U12345678 with AT give one key
 * and a prefix is never put twice, so a key keyed again stays the same. Text that cannot be read stays as written
 * (a person sees it on the card) and never matches: see `hasTaxId`.
 * `documentTaxIdKeySql` applies the same steps in SQL; keep the two in step.
 */
export function documentTaxIdKey(
  raw: string,
  country: string | null | undefined,
  orgCountryCode: string | null | undefined,
): string {
  const org = isoCountry(orgCountryCode);
  const id = canonicalTaxId(raw, isoCountry(country) ?? org, orgCountryCode);
  if (!id) return raw.trim();
  if (!id.country || id.country === org) return id.number;
  // A number outside the EU may already carry its country (a key keyed again).
  const carried =
    !EU_COUNTRY_CODES.has(id.country) &&
    !/^CHE\d/.test(id.number) &&
    id.number.startsWith(id.country);
  if (carried) return id.number;
  return (id.country === "GR" ? "EL" : id.country) + id.number;
}

/** SQL of `documentTaxIdKey` over a tax ID column and an optional country column; NULL for unreadable text. */
export function documentTaxIdKeySql(
  column: SQLWrapper,
  countryColumn: SQLWrapper | null,
  orgCountryCode: string | null | undefined,
): SQL {
  const org = isoCountry(orgCountryCode);
  const orgSql = org === null ? sql`null::text` : sql`${org}::text`;
  const r = readableTaxSql(column);
  const iso = (value: SQL) =>
    sql`(case when upper(trim(${value})) ~ '^[A-Z]{2}$' then (case when upper(trim(${value})) = 'EL' then 'GR' else upper(trim(${value})) end) end)`;
  const given =
    countryColumn === null
      ? orgSql
      : sql`coalesce(${iso(sql`${countryColumn}::text`)}, ${orgSql})`;
  const greekGuess =
    org === "GR"
      ? sql`(case when ${r} ~ '^[0-9]{9}$' then 'GR' end)`
      : sql`null::text`;
  const eu = sql.join(
    [...EU_COUNTRY_CODES].map((c) => sql`${c}`),
    sql`, `,
  );
  const first2 = sql`substr(${r}, 1, 2)`;
  const prefixIsEu = sql`(${r} ~ '^[A-Z]{2}[A-Z0-9]' and (case when ${first2} = 'EL' then 'GR' else ${first2} end) in (${eu}))`;
  const prefixIsOther = sql`(${r} ~ '^(GB|XI)[A-Z0-9]')`;
  const swiss = sql`(${r} ~ '^CHE[0-9]')`;
  const country = sql`(case
    when ${swiss} then 'CH'
    when ${prefixIsEu} then (case when ${first2} = 'EL' then 'GR' else ${first2} end)
    when ${prefixIsOther} then ${first2}
    else coalesce(${given}, ${greekGuess}) end)`;
  const number = sql`(case
    when ${swiss} then ${r}
    when ${prefixIsEu} or ${prefixIsOther} then substr(${r}, 3)
    else ${r} end)`;
  return sql`(case
    when ${r} is null then null
    when ${country} is null or ${country} = ${orgSql} then ${number}
    when ${country} not in (${eu}) and not ${swiss} and substr(${number}, 1, 2) = ${country} then ${number}
    else (case when ${country} = 'GR' then 'EL' else ${country} end) || ${number} end)`;
}
