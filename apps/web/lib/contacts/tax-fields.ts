import { getTableColumns, sql, type SQL } from "drizzle-orm";
import { contactIdentifiers, contacts } from "@opentab/db/schema";
import { EU_COUNTRY_CODES } from "@/lib/utils";

export const VAT_SCHEME = "vat";
export const GEMI_SCHEME = "gr:gemi";
/** The tax office of a contact with no tax ID; with one, it is the authority of that row. */
export const OFFICE_SCHEME = "gr:tax_office";

/** One column of the contact's identifier row for a scheme (null when none). */
function identifierColumn(
  column:
    | typeof contactIdentifiers.value
    | typeof contactIdentifiers.authority
    | typeof contactIdentifiers.countryCode,
  scheme: string,
): SQL {
  return sql`(select ${column} from ${contactIdentifiers} where ${contactIdentifiers.orgId} = ${contacts.orgId} and ${contactIdentifiers.contactId} = ${contacts.id} and ${contactIdentifiers.scheme} = ${scheme})`;
}

/**
 * The stored VAT value has no own-country prefix; EU contacts show it again
 * (EL for GR). A value that starts with a letter (a foreign prefix) is shown as stored.
 */
function withVatPrefix(value: SQL): SQL {
  const eu = sql.join(
    [...EU_COUNTRY_CODES].map((code) => sql`${code}`),
    sql`, `,
  );
  const country = sql`upper(coalesce(${identifierColumn(contactIdentifiers.countryCode, VAT_SCHEME)}, ${contacts.countryCode}))`;
  return sql`case when ${value} ~ '^[0-9]' and ${country} in (${eu}) then (case when ${country} = 'GR' then 'EL' else ${country} end) || ${value} else ${value} end`;
}

/**
 * The tax ID, tax office and registry number of a contact, read from its
 * identifier rows. A contact made before them still shows the old columns.
 * Spread into a select on `contacts`.
 */
export const contactTaxFields = {
  vatNumber: sql<
    string | null
  >`coalesce(${withVatPrefix(identifierColumn(contactIdentifiers.value, VAT_SCHEME))}, ${contacts.vatNumber})`,
  taxOffice: sql<
    string | null
  >`coalesce(${identifierColumn(contactIdentifiers.authority, VAT_SCHEME)}, ${identifierColumn(contactIdentifiers.authority, OFFICE_SCHEME)}, ${contacts.taxOffice})`,
  arGemi: sql<
    string | null
  >`coalesce(${identifierColumn(contactIdentifiers.value, GEMI_SCHEME)}, ${contacts.arGemi})`,
};

/** Every contact column, with the tax fields above in place of the old ones. */
export const contactColumns = {
  ...getTableColumns(contacts),
  ...contactTaxFields,
};
