import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  contactIdentifiers,
  contacts,
  organisations,
  type NewContactIdentifier,
} from "@opentab/db/schema";
import { detectCountryFromTaxId } from "@/lib/utils";
import { GEMI_SCHEME, VAT_SCHEME } from "./tax-fields";
import { normalizeTaxId } from "./tax-id";

export interface TaxFields {
  vatNumber?: string | null;
  taxOffice?: string | null;
  arGemi?: string | null;
}

/** A field left out is `undefined`; blank text clears it. */
const clean = (v: string | null | undefined): string | null | undefined =>
  v === undefined ? undefined : v?.trim() || null;

/** The identifier rows for the tax fields of a new contact. */
export function taxIdentifierRows(
  orgId: string,
  contactId: string,
  fields: TaxFields,
  orgCountryCode: string | null | undefined,
  countryCode?: string | null,
): NewContactIdentifier[] {
  const vat = clean(fields.vatNumber);
  const gemi = clean(fields.arGemi);
  const country = (
    (vat && detectCountryFromTaxId(vat)) ||
    countryCode
  )?.toUpperCase();
  const rows: NewContactIdentifier[] = [];
  const value = vat ? normalizeTaxId(vat, orgCountryCode).slice(0, 50) : "";
  if (value) {
    rows.push({
      orgId,
      contactId,
      scheme: VAT_SCHEME,
      value,
      countryCode: country && /^[A-Z]{2}$/.test(country) ? country : null,
      authority: clean(fields.taxOffice)?.slice(0, 255) ?? null,
    });
  }
  if (gemi) {
    rows.push({
      orgId,
      contactId,
      scheme: GEMI_SCHEME,
      value: gemi.slice(0, 50),
    });
  }
  return rows;
}

async function orgCountry(db: Db, orgId: string) {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.countryCode;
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
      await orgCountry(db, orgId),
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
 * Changes the tax fields of one contact: a field left out keeps its value,
 * blank clears it. A contact made before identifiers is moved over first and
 * its old columns are emptied, so nothing reads the old value again.
 */
export async function saveTaxFields(
  db: Db,
  orgId: string,
  contactId: string,
  patch: TaxFields,
  countryCode?: string | null,
): Promise<void> {
  const orgCountryCode = await orgCountry(db, orgId);
  const [old] = await db
    .select({
      vatNumber: contacts.vatNumber,
      taxOffice: contacts.taxOffice,
      arGemi: contacts.arGemi,
      country: contacts.countryCode,
    })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
  if (!old) return;
  const current = await db
    .select()
    .from(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        eq(contactIdentifiers.contactId, contactId),
        inArray(contactIdentifiers.scheme, [VAT_SCHEME, GEMI_SCHEME]),
      ),
    );
  const vatRow = current.find((r) => r.scheme === VAT_SCHEME);
  const gemiRow = current.find((r) => r.scheme === GEMI_SCHEME);
  const pick = (
    sent: string | null | undefined,
    stored: string | null | undefined,
  ) => (sent === undefined ? (stored ?? null) : sent);
  const next = taxIdentifierRows(
    orgId,
    contactId,
    {
      vatNumber: pick(clean(patch.vatNumber), vatRow?.value ?? old.vatNumber),
      taxOffice: pick(
        clean(patch.taxOffice),
        vatRow?.authority ?? old.taxOffice,
      ),
      arGemi: pick(clean(patch.arGemi), gemiRow?.value ?? old.arGemi),
    },
    orgCountryCode,
    countryCode ?? old.country,
  );
  await db
    .delete(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        eq(contactIdentifiers.contactId, contactId),
        inArray(contactIdentifiers.scheme, [VAT_SCHEME, GEMI_SCHEME]),
      ),
    );
  await addTaxFields(db, next);
  if (old.vatNumber || old.taxOffice || old.arGemi) {
    await db
      .update(contacts)
      .set({ vatNumber: null, taxOffice: null, arGemi: null })
      .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
  }
}
