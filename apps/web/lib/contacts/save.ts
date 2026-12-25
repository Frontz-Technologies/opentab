import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  contactIdentifiers,
  contacts,
  organisations,
  type NewContactIdentifier,
} from "@opentab/db/schema";
import {
  GEMI_SCHEME,
  OFFICE_SCHEME,
  organisationCountry,
  VAT_SCHEME,
} from "./tax-fields";
import { canonicalTaxId, isoCountry } from "./tax-id";

export interface TaxFields {
  vatNumber?: string | null;
  taxOffice?: string | null;
  arGemi?: string | null;
  /** Set when the patch changes the contact's country; the stored number's country follows it. */
  countryCode?: string | null;
}

const TAX_SCHEMES = [VAT_SCHEME, GEMI_SCHEME, OFFICE_SCHEME];

/** A field left out is `undefined`; blank text clears it. */
const clean = (v: string | null | undefined): string | null | undefined =>
  v === undefined ? undefined : v?.trim() || null;

/**
 * The identifier rows for the tax fields of a contact: the VAT number (bare,
 * with its country and the tax office), the registry number, or the tax office
 * alone.
 */
export function taxIdentifierRows(
  orgId: string,
  contactId: string,
  fields: TaxFields,
  orgCountryCode: string | null | undefined,
  countryCode?: string | null,
): NewContactIdentifier[] {
  const vat = clean(fields.vatNumber);
  const gemi = clean(fields.arGemi);
  const office = clean(fields.taxOffice);
  const taxId = vat ? canonicalTaxId(vat, countryCode, orgCountryCode) : null;
  const rows: NewContactIdentifier[] = [];
  if (taxId) {
    rows.push({
      orgId,
      contactId,
      scheme: VAT_SCHEME,
      value: taxId.number.slice(0, 50),
      countryCode: taxId.country,
      authority: office ?? null,
    });
  } else if (office) {
    rows.push({
      orgId,
      contactId,
      scheme: OFFICE_SCHEME,
      value: office.slice(0, 50),
      authority: office,
    });
  }
  if (gemi) {
    rows.push({ orgId, contactId, scheme: GEMI_SCHEME, value: gemi });
  }
  return rows;
}

/** Stores the tax fields of a contact just inserted. */
export async function addContactTaxFields(
  db: Db,
  orgId: string,
  contactId: string,
  fields: TaxFields,
  countryCode?: string | null,
): Promise<void> {
  await addTaxFields(
    db,
    taxIdentifierRows(
      orgId,
      contactId,
      fields,
      await organisationCountry(db, orgId),
      countryCode,
    ),
  );
}

/** Stores the tax fields of contacts just inserted, in one statement. */
export async function addTaxFields(
  db: Db,
  rows: NewContactIdentifier[],
): Promise<void> {
  if (rows.length === 0) return;
  await db.insert(contactIdentifiers).values(rows).onConflictDoNothing();
}

/**
 * Stores the tax fields of imported contacts: `landed` are the rows the insert
 * kept (a row that lost its idempotency key to an earlier one is not among
 * them), `values` the rows as inserted, each with the `__vatNumber` the importer
 * put on it. Two rows with one key insert once: the first one lands, so its tax
 * ID belongs to the contact.
 */
export async function addImportedTaxFields(
  db: Db,
  orgId: string,
  orgCountryCode: string | null,
  landed: { id: string; key: string | null }[],
  values: Record<string, unknown>[],
): Promise<void> {
  const byKey = new Map<unknown, Record<string, unknown>>();
  for (const v of values) {
    if (!byKey.has(v.importIdempotencyKey))
      byKey.set(v.importIdempotencyKey, v);
  }
  await addTaxFields(
    db,
    landed.flatMap((l) => {
      const v = byKey.get(l.key);
      return v
        ? taxIdentifierRows(
            orgId,
            l.id,
            { vatNumber: v.__vatNumber as string | null },
            orgCountryCode,
            v.countryCode as string | null,
          )
        : [];
    }),
  );
}

/**
 * Changes the tax fields of one contact: a field left out keeps its value,
 * blank clears it. The country of the number is the contact's own country
 * (saved before this call), so changing the country alone moves it too.
 */
export async function saveTaxFields(
  db: Db,
  orgId: string,
  contactId: string,
  patch: TaxFields,
): Promise<void> {
  const orgCountryCode = await organisationCountry(db, orgId);
  const [contact] = await db
    .select({ country: contacts.countryCode })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
  if (!contact) return;
  const current = await db
    .select()
    .from(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        eq(contactIdentifiers.contactId, contactId),
        inArray(contactIdentifiers.scheme, TAX_SCHEMES),
      ),
    );
  const vatRow = current.find((r) => r.scheme === VAT_SCHEME);
  const gemiRow = current.find((r) => r.scheme === GEMI_SCHEME);
  const officeRow = current.find((r) => r.scheme === OFFICE_SCHEME);
  const vatSent = clean(patch.vatNumber);
  /** The sent value wins; a field left out keeps the stored one. */
  const pick = (
    sent: string | null | undefined,
    stored: string | null | undefined,
  ) => (sent === undefined ? (stored ?? null) : sent);
  const next = taxIdentifierRows(
    orgId,
    contactId,
    {
      vatNumber: pick(vatSent, vatRow?.value),
      taxOffice: pick(
        clean(patch.taxOffice),
        vatRow?.authority ?? officeRow?.authority,
      ),
      arGemi: pick(clean(patch.arGemi), gemiRow?.value),
    },
    orgCountryCode,
    contact.country,
  ).map((row) =>
    // A stored number is already bare; its country changes only when the patch changes the contact's country.
    row.scheme === VAT_SCHEME && vatSent === undefined && vatRow
      ? {
          ...row,
          value: vatRow.value,
          countryCode:
            patch.countryCode === undefined
              ? vatRow.countryCode
              : isoCountry(contact.country),
        }
      : row,
  );
  await db
    .delete(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        eq(contactIdentifiers.contactId, contactId),
        inArray(contactIdentifiers.scheme, TAX_SCHEMES),
      ),
    );
  await addTaxFields(db, next);
}
