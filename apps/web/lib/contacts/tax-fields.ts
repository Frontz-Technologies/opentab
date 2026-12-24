import { getTableColumns, sql, type SQL } from "drizzle-orm";
import { contactIdentifiers, contacts } from "@opentab/db/schema";
import { EU_COUNTRY_CODES } from "@/lib/utils";

export const VAT_SCHEME = "vat";
export const GEMI_SCHEME = "gr:gemi";
/** The tax office of a contact with no tax ID; with one, it is the authority of that row. */
export const OFFICE_SCHEME = "gr:tax_office";

const ci = contactIdentifiers;
const ofContact = sql`${ci.orgId} = ${contacts.orgId} and ${ci.contactId} = ${contacts.id}`;

/**
 * The stored VAT value has no own-country prefix; an EU contact shows its
 * country's (EL for GR). A value that starts with a letter (a foreign prefix)
 * is shown as stored.
 */
function vatDisplay(): SQL {
  const eu = sql.join(
    [...EU_COUNTRY_CODES].map((code) => sql`${code}`),
    sql`, `,
  );
  const country = sql`upper(coalesce(${ci.countryCode}, ${contacts.countryCode}))`;
  return sql`(select case when ${ci.value} ~ '^[0-9]' and ${country} in (${eu}) then (case when ${country} = 'GR' then 'EL' else ${country} end) || ${ci.value} else ${ci.value} end from ${ci} where ${ofContact} and ${ci.scheme} = ${VAT_SCHEME})`;
}

/**
 * The tax ID, tax office and registry number of a contact, read from its
 * identifier rows (one subquery each). A contact made before them still shows
 * the old columns. Spread into a select on `contacts`.
 */
export const contactTaxFields = {
  vatNumber: sql<
    string | null
  >`coalesce(${vatDisplay()}, ${contacts.vatNumber})`,
  taxOffice: sql<
    string | null
  >`coalesce((select ${ci.authority} from ${ci} where ${ofContact} and ${ci.scheme} in (${VAT_SCHEME}, ${OFFICE_SCHEME}) order by (${ci.scheme} = ${VAT_SCHEME}) desc, ${ci.authority} is null limit 1), ${contacts.taxOffice})`,
  arGemi: sql<
    string | null
  >`coalesce((select ${ci.value} from ${ci} where ${ofContact} and ${ci.scheme} = ${GEMI_SCHEME}), ${contacts.arGemi})`,
};

/** Every contact column, with the tax fields above in place of the old ones. */
export const contactColumns = {
  ...getTableColumns(contacts),
  ...contactTaxFields,
};
