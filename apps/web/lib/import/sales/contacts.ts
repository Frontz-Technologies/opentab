import { and, eq, inArray } from "drizzle-orm";
import {
  contacts,
  contactIdentifiers,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { contactNameKey } from "@/lib/documents";
import { addImportedTaxFields, canonicalTaxId } from "@/lib/contacts";
import { computeIdempotencyKey } from "../core/idempotency";

export interface TaxId {
  number: string;
  country: string | null;
}

export interface SavedContact {
  id: string;
  displayName: string;
  type: "client" | "supplier" | "both";
  taxIds: TaxId[];
}

export interface ContactIndex {
  orgCountry: string | null;
  byKey: Map<string, SavedContact[]>;
  byTax: Map<string, SavedContact[]>;
}

export type Match =
  | { kind: "found"; contact: SavedContact }
  | { kind: "ambiguous"; contacts: SavedContact[] }
  | { kind: "taxIdDiffers"; contact: SavedContact }
  | { kind: "none" };

// The only contact, else the one with the same spelling, else ambiguous.
function pick(list: SavedContact[], name: string): Match {
  const spelled = list.filter((c) => c.displayName === name);
  const contact =
    spelled.length === 1 ? spelled[0] : list.length === 1 ? list[0] : null;
  return contact
    ? { kind: "found", contact }
    : { kind: "ambiguous", contacts: list };
}

/**
 * Finds the contact for a row. The tax ID comes first, whatever the name:
 * among several contacts with it, the ones with the row's name key. With no
 * contact of that tax ID the name decides: a contact with another tax ID is
 * no match.
 */
function matchContact(
  withTaxId: SavedContact[],
  sameKey: SavedContact[],
  name: string,
  taxId: string,
  tax: (c: SavedContact) => string,
): Match {
  if (withTaxId.length > 0) {
    const key = contactNameKey(name);
    const named = withTaxId.filter(
      (c) => contactNameKey(c.displayName) === key,
    );
    return pick(named.length > 0 ? named : withTaxId, name);
  }
  if (sameKey.length === 0) return { kind: "none" };
  const match = pick(sameKey, name);
  if (match.kind !== "found") return match;
  const own = tax(match.contact);
  return taxId && own && own !== taxId
    ? { kind: "taxIdDiffers", contact: match.contact }
    : match;
}

/**
 * A normalised tax ID, or "" for a filler such as 000000000 or N/A: under five
 * characters, no digit, or one digit repeated. No country checksum: a real
 * number with a typo must not fall back to the name.
 */
function usableTaxId(normalised: string): string {
  const usable =
    normalised.length >= 5 &&
    /\d/.test(normalised) &&
    !/^(\d)\1*$/.test(normalised);
  return usable ? normalised : "";
}

// A supplier-only contact is a customer of last resort.
const customersFirst = (list: SavedContact[]) =>
  list.some((c) => c.type !== "supplier")
    ? list.filter((c) => c.type !== "supplier")
    : list;

/** A tax ID as the import reads it: canonical, or null for filler text. */
export function readTaxId(
  raw: string,
  country: string | null,
  orgCountry: string | null,
): TaxId | null {
  const id = canonicalTaxId(raw, country, orgCountry);
  if (!id) return null;
  return usableTaxId(id.number) === ""
    ? null
    : { number: id.number, country: id.country };
}

/** Adds a contact to the index: by name key, and once per different number. */
export function indexContact(index: ContactIndex, contact: SavedContact): void {
  const key = contactNameKey(contact.displayName);
  index.byKey.set(key, [...(index.byKey.get(key) ?? []), contact]);
  const seen = new Set<string>();
  for (const taxId of contact.taxIds) {
    if (seen.has(taxId.number)) continue;
    seen.add(taxId.number);
    index.byTax.set(taxId.number, [
      ...(index.byTax.get(taxId.number) ?? []),
      contact,
    ]);
  }
}

/** The organisation's contacts, read in three queries, indexed once. */
export async function loadContactIndex(
  db: Db,
  orgId: string,
): Promise<ContactIndex> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const orgCountry = org?.countryCode ?? null;
  const saved = await db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      type: contacts.type,
    })
    .from(contacts)
    .where(eq(contacts.orgId, orgId));
  const identifiers = await db
    .select({
      contactId: contactIdentifiers.contactId,
      value: contactIdentifiers.value,
      countryCode: contactIdentifiers.countryCode,
    })
    .from(contactIdentifiers)
    .where(
      and(
        eq(contactIdentifiers.orgId, orgId),
        inArray(contactIdentifiers.scheme, ["vat", "tin"]),
      ),
    );
  const taxIdsOf = new Map<string, TaxId[]>();
  for (const row of identifiers) {
    const taxId = readTaxId(row.value, row.countryCode, orgCountry);
    if (!taxId) continue;
    const list = taxIdsOf.get(row.contactId) ?? [];
    list.push(taxId);
    taxIdsOf.set(row.contactId, list);
  }
  const index: ContactIndex = {
    orgCountry,
    byKey: new Map(),
    byTax: new Map(),
  };
  for (const row of saved) {
    indexContact(index, {
      id: row.id,
      displayName: row.displayName,
      type: row.type,
      taxIds: taxIdsOf.get(row.id) ?? [],
    });
  }
  return index;
}

/**
 * The contact for a document of an import: the saved one the index holds, or,
 * when `create` and none was found, a new one inserted in `tx`. The caller adds
 * `added` to the index with indexContact only AFTER its transaction commits;
 * contactFor itself never changes the index.
 */
export async function contactFor(
  tx: Db,
  index: ContactIndex,
  orgId: string,
  client: { name: string; taxId?: string },
  create: boolean,
): Promise<
  | { id: string; added?: SavedContact }
  | {
      refused: "ambiguous" | "taxIdDiffers" | "notFound" | "taxIdUnreadable";
      names: string[];
    }
> {
  const stated = client.taxId?.trim() ?? "";
  if (stated && canonicalTaxId(stated, null, null) === null)
    return { refused: "taxIdUnreadable", names: [] };
  const taxId = stated ? readTaxId(stated, null, index.orgCountry) : null;
  const match = findContact(index, client.name, taxId);
  if (match.kind === "found") return { id: match.contact.id };
  if (match.kind === "ambiguous")
    return {
      refused: "ambiguous",
      names: match.contacts.map((c) => c.displayName),
    };
  if (match.kind === "taxIdDiffers")
    return { refused: "taxIdDiffers", names: [match.contact.displayName] };
  if (!create) return { refused: "notFound", names: [] };
  const key = computeIdempotencyKey([
    orgId,
    "auto-contact",
    contactNameKey(client.name),
    taxId?.number ?? "",
  ]);
  const [landed] = await tx
    .insert(contacts)
    .values({
      orgId,
      type: "client",
      classification: "business",
      displayName: client.name,
      importIdempotencyKey: key,
    })
    .onConflictDoNothing()
    .returning({ id: contacts.id });
  let id: string;
  if (landed) {
    id = landed.id;
    await addImportedTaxFields(
      tx,
      orgId,
      index.orgCountry,
      [{ id, key }],
      [{ importIdempotencyKey: key, __vatNumber: taxId ? stated : null }],
    );
  } else {
    const [existing] = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(eq(contacts.orgId, orgId), eq(contacts.importIdempotencyKey, key)),
      );
    id = existing.id;
  }
  return {
    id,
    added: {
      id,
      displayName: client.name,
      type: "client",
      taxIds: taxId ? [taxId] : [],
    },
  };
}

/** Two TaxIds are the same when the numbers match and their countries do not clash. */
const sameTaxId = (a: TaxId, b: TaxId) =>
  a.number === b.number &&
  !(a.country !== null && b.country !== null && a.country !== b.country);

/** The saved contact for a name and tax ID: the tax ID first, then the name. */
export function findContact(
  index: ContactIndex,
  name: string,
  taxId: TaxId | null,
): Match {
  const withTaxId = customersFirst(
    taxId
      ? (index.byTax.get(taxId.number) ?? []).filter((c) =>
          c.taxIds.some((t) => sameTaxId(t, taxId)),
        )
      : [],
  );
  const sameKey = customersFirst(index.byKey.get(contactNameKey(name)) ?? []);
  return matchContact(
    withTaxId,
    sameKey,
    name,
    taxId ? taxId.number : "",
    (contact) => {
      const own = taxId
        ? contact.taxIds.find((t) => sameTaxId(t, taxId))
        : undefined;
      if (own) return own.number;
      const first = contact.taxIds[0];
      return first ? `${first.country}:${first.number}` : "";
    },
  );
}
