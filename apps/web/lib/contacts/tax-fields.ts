import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { SelectedFields } from "drizzle-orm/pg-core";
import type { Db } from "@opentab/db";
import {
  contactIdentifiers,
  contacts,
  organisations,
  type Contact,
} from "@opentab/db/schema";
import { taxIdDisplay } from "./tax-id";

export const VAT_SCHEME = "vat";
export const GEMI_SCHEME = "gr:gemi";
/** The tax office of a contact with no tax ID; with one, it is the authority of the VAT row. */
export const OFFICE_SCHEME = "gr:tax_office";

const ci = contactIdentifiers;
const ALL_COLUMNS = getTableColumns(contacts);

/** A contact as lists and forms get it: its row with the tax ID as people write it. */
export type ContactWithVat = Contact & { vatNumber: string | null };

/** The contact edit form's contact: its row with all its tax fields. */
export type ContactWithTaxFields = Contact & ContactTaxFields;

export interface ContactTaxFields {
  vatNumber: string | null;
  taxOffice: string | null;
  arGemi: string | null;
}

/**
 * Selects contacts (all their columns, or the ones given) with the VAT row
 * joined once: add `.where(...)`, then pass each row through `withVatNumber`.
 * The organisation's country is read by the caller once, not joined per row.
 */
export function selectContactsWithVat<
  C extends SelectedFields = typeof ALL_COLUMNS,
>(db: Db, orgCountry: string | null, columns: C = ALL_COLUMNS as unknown as C) {
  return db
    .select({
      ...columns,
      vatValue: ci.value,
      vatCountry: ci.countryCode,
      contactCountry: contacts.countryCode,
      orgCountry: sql<string | null>`cast(${orgCountry} as text)`,
    })
    .from(contacts)
    .leftJoin(
      ci,
      and(
        // The composite key keeps both rows in one organisation; leaving org_id
        // out lets the planner use the (contact_id, scheme) unique index even
        // before the table has statistics.
        eq(ci.contactId, contacts.id),
        eq(ci.scheme, VAT_SCHEME),
      ),
    );
}

/** The row of `selectContactsWithVat` with `vatNumber` in place of the joined parts: the prefix of its country, unless that is the organisation's own. */
export function withVatNumber<
  T extends {
    vatValue: string | null;
    vatCountry: string | null;
    contactCountry: string | null;
    orgCountry: string | null;
  },
>(
  row: T,
): Omit<T, "vatValue" | "vatCountry" | "contactCountry" | "orgCountry"> & {
  vatNumber: string | null;
} {
  const { vatValue, vatCountry, contactCountry, orgCountry, ...rest } = row;
  return {
    ...rest,
    vatNumber: vatValue
      ? taxIdDisplay(vatValue, vatCountry ?? contactCountry, orgCountry)
      : null,
  };
}

/** The country of an organisation, null when it has none. */
export async function organisationCountry(
  db: Db,
  orgId: string,
): Promise<string | null> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.countryCode ?? null;
}

/**
 * Adds `vatNumber` to a page of contacts already read, with one query on their
 * ids: a page of 50 out of 20,000 contacts joins 50 rows, not 20,000.
 */
export async function withVatNumbers<
  T extends { id: string; countryCode: string | null },
>(
  db: Db,
  orgId: string,
  rows: T[],
): Promise<(T & { vatNumber: string | null })[]> {
  if (rows.length === 0) return [];
  const found = await db
    .select({
      contactId: ci.contactId,
      value: ci.value,
      countryCode: ci.countryCode,
    })
    .from(ci)
    .where(
      and(
        eq(ci.orgId, orgId),
        eq(ci.scheme, VAT_SCHEME),
        inArray(
          ci.contactId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const byContact = new Map(found.map((f) => [f.contactId, f]));
  const orgCountry = await organisationCountry(db, orgId);
  return rows.map((row) => {
    const vat = byContact.get(row.id);
    return {
      ...row,
      vatNumber: vat
        ? taxIdDisplay(
            vat.value,
            vat.countryCode ?? row.countryCode,
            orgCountry,
          )
        : null,
    };
  });
}

/** The tax fields of one contact of one organisation. */
export async function contactTaxFieldsOf(
  db: Db,
  orgId: string,
  contactId: string,
  contactCountry: string | null,
): Promise<ContactTaxFields> {
  const rows = await db
    .select()
    .from(ci)
    .where(
      and(
        eq(ci.orgId, orgId),
        eq(ci.contactId, contactId),
        inArray(ci.scheme, [VAT_SCHEME, GEMI_SCHEME, OFFICE_SCHEME]),
      ),
    );
  const vat = rows.find((r) => r.scheme === VAT_SCHEME);
  const orgCountry = await organisationCountry(db, orgId);
  return {
    vatNumber: vat
      ? taxIdDisplay(vat.value, vat.countryCode ?? contactCountry, orgCountry)
      : null,
    taxOffice:
      vat?.authority ??
      rows.find((r) => r.scheme === OFFICE_SCHEME)?.authority ??
      null,
    arGemi: rows.find((r) => r.scheme === GEMI_SCHEME)?.value ?? null,
  };
}
