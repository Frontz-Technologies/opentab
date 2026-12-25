import { and, eq, inArray } from "drizzle-orm";
import {
  contactIdentifiers,
  contacts,
  documents,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { canonicalTaxId } from "@/lib/contacts";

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

/**
 * What issuing the document now would freeze as its counterparty values: the
 * ones it states, completed from the contact. Null where neither has a value.
 */
export async function counterpartyPreview(
  db: Db,
  orgId: string,
  doc: Own,
): Promise<{
  counterpartyTaxId: string | null;
  counterpartyCountry: string | null;
  counterpartyDetails: Record<string, string> | null;
}> {
  const f = await frozenCounterparty(db, orgId, doc);
  return {
    counterpartyTaxId: f.counterpartyTaxId ?? null,
    counterpartyCountry: f.counterpartyCountry ?? null,
    counterpartyDetails: (f.counterpartyDetails ?? null) as Record<
      string,
      string
    > | null,
  };
}

/** The organisation's own country, which decides how a bare tax ID is read. */
async function orgCountryOf(db: Db, orgId: string): Promise<string | null> {
  const [org] = await db
    .select({ country: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.country ?? null;
}

/**
 * The one reading of a counterparty tax ID a document stores: the bare number
 * and its country. Text that cannot be read stays as typed, and a tax ID that
 * is not stated is not touched.
 */
export function canonicalCounterparty<
  T extends Pick<Own, "counterpartyTaxId" | "counterpartyCountry">,
>(input: T, orgCountry: string | null): T {
  const raw = input.counterpartyTaxId;
  if (typeof raw !== "string") return { ...input };
  const id = canonicalTaxId(raw, input.counterpartyCountry, orgCountry);
  if (!id) return { ...input };
  return {
    ...input,
    counterpartyTaxId: id.number,
    counterpartyCountry: id.country ?? input.counterpartyCountry,
  };
}

/** `canonicalCounterparty` with the organisation's country read only when a tax ID is stated. */
export async function canonicalParty<
  T extends Pick<Own, "counterpartyTaxId" | "counterpartyCountry">,
>(db: Db, orgId: string, input: T): Promise<T> {
  if (typeof input.counterpartyTaxId !== "string") return input;
  return canonicalCounterparty(input, await orgCountryOf(db, orgId));
}
