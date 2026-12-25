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
  const [contact] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, own.contactId)));
  if (!contact) return {};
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
  );
  return {
    counterpartyName: own.counterpartyName ?? contact.displayName,
    counterpartyTaxId: own.counterpartyTaxId ?? id?.value ?? null,
    counterpartyCountry:
      own.counterpartyCountry ??
      id?.countryCode ??
      contact.countryCode?.toUpperCase() ??
      null,
    counterpartyDetails:
      own.counterpartyDetails ??
      (Object.keys(address).length > 0 ? address : null),
  };
}
