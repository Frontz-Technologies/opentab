import { and, eq, inArray } from "drizzle-orm";
import { contactIdentifiers, contacts, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

type Own = Pick<
  typeof documents.$inferInsert,
  | "contactId"
  | "counterpartyName"
  | "counterpartyTaxId"
  | "counterpartyCountry"
  | "counterpartyDetails"
>;

/** What a contact would give a document today: its name, tax ID, country, address and e-mail. */
export type ContactSnapshot = {
  name: string;
  taxId: string | null;
  country: string | null;
  details: Record<string, string> | null;
  email: string | null;
};

/**
 * The contact as a document takes it over: VAT before TIN as the tax ID,
 * the identifier's country before the contact's (upper case), the address
 * lines that are set. Null when there is no such contact in the organisation.
 */
export async function contactSnapshot(
  db: Db,
  orgId: string,
  contactId: string,
): Promise<ContactSnapshot | null> {
  const [contact] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));
  if (!contact) return null;
  const ids = await db
    .select()
    .from(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        eq(contactIdentifiers.contactId, contact.id),
        inArray(contactIdentifiers.scheme, ["vat", "tin"]),
      ),
    );
  const id = ids.find((i) => i.scheme === "vat") ?? ids[0];
  const address = Object.fromEntries(
    (
      [
        ["addressLine1", contact.addressLine1],
        ["addressLine2", contact.addressLine2],
        ["city", contact.city],
        ["postalCode", contact.postalCode],
        ["region", contact.region],
      ] as const
    ).filter(([, v]) => v),
  ) as Record<string, string>;
  return {
    name: contact.displayName,
    taxId: id?.value ?? null,
    country: id?.countryCode ?? contact.countryCode?.toUpperCase() ?? null,
    details: Object.keys(address).length > 0 ? address : null,
    email: contact.email,
  };
}

/**
 * The counterparty as an issued document keeps it: name, tax ID (bare, VAT
 * before TIN), country and address copied from the contact, so renaming or
 * moving the contact later never changes a document that was issued. A value
 * the document already states is kept. A draft is not frozen: it follows the
 * contact until it is issued.
 */
export async function frozenCounterparty(
  db: Db,
  orgId: string,
  own: Own,
): Promise<Own> {
  if (!own.contactId) return {};
  const contact = await contactSnapshot(db, orgId, own.contactId);
  if (!contact) return {};
  return {
    counterpartyName: own.counterpartyName ?? contact.name,
    counterpartyTaxId: own.counterpartyTaxId ?? contact.taxId,
    counterpartyCountry: own.counterpartyCountry ?? contact.country,
    counterpartyDetails: own.counterpartyDetails ?? contact.details,
  };
}
