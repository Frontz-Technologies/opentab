import { and, eq, inArray } from "drizzle-orm";
import {
  contacts,
  contactIdentifiers,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { contactNameKey } from "@/lib/inbox";
import {
  addContactTaxFields,
  addImportedTaxFields,
  canonicalTaxId,
} from "@/lib/contacts";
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
  orgCountry: string;
  byKey: Map<string, SavedContact[]>;
  byTax: Map<string, SavedContact[]>;
  /** Name keys the file uses with different tax IDs. */
  severalTaxIds: Set<string>;
}

export type Match =
  | { kind: "found"; contact: SavedContact }
  | { kind: "ambiguous"; contacts: SavedContact[] }
  | { kind: "taxIdDiffers"; contact: SavedContact }
  | { kind: "taxIdsInFile" }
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
 * The tax ID comes first, whatever the name: among several with it, the ones
 * with the row's name key. With no contact of that tax ID the name decides.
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
 * "" for a filler tax ID. No checksum: a real number with a typo must not fall
 * back to the name.
 */
function usableTaxId(normalised: string): string {
  const usable =
    normalised.length >= 5 &&
    /\d/.test(normalised) &&
    !/^(\d)\1*$/.test(normalised);
  return usable ? normalised : "";
}

// Who a row can mean. A supplier-only contact is a customer of last resort.
const CANDIDATES = {
  customer: (list: SavedContact[]) =>
    list.some((c) => c.type !== "supplier")
      ? list.filter((c) => c.type !== "supplier")
      : list,
  supplier: (list: SavedContact[]) => list.filter((c) => c.type !== "client"),
};

/** A tax ID as the import reads it: canonical, or null for filler text. */
export function readTaxId(
  raw: string,
  country: string | null,
  orgCountry: string | null,
): TaxId | null {
  const id = canonicalTaxId(raw, country, orgCountry);
  return id && usableTaxId(id.number) ? id : null;
}

/** Adds a contact to the index: by name key, and once per different number. */
export function indexContact(index: ContactIndex, contact: SavedContact): void {
  const key = contactNameKey(contact.displayName);
  index.byKey.set(key, [...(index.byKey.get(key) ?? []), contact]);
  for (const number of new Set(contact.taxIds.map((t) => t.number))) {
    index.byTax.set(number, [...(index.byTax.get(number) ?? []), contact]);
  }
}

/** The organisation's contacts as saved, with their vat/tin identifiers, one or all. */
async function savedContacts(
  db: Db,
  orgId: string,
  orgCountry: string,
  id?: string,
): Promise<SavedContact[]> {
  const saved = await db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      type: contacts.type,
    })
    .from(contacts)
    .where(
      and(eq(contacts.orgId, orgId), ...(id ? [eq(contacts.id, id)] : [])),
    );
  if (saved.length === 0) return [];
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
  return saved.map((row) => ({
    id: row.id,
    displayName: row.displayName,
    type: row.type,
    taxIds: taxIdsOf.get(row.id) ?? [],
  }));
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
  if (!org) throw new Error("Organisation not found");
  const orgCountry = org.countryCode;
  const index: ContactIndex = {
    orgCountry,
    byKey: new Map(),
    byTax: new Map(),
    severalTaxIds: new Set(),
  };
  for (const saved of await savedContacts(db, orgId, orgCountry)) {
    indexContact(index, saved);
  }
  return index;
}

/**
 * Notes the names a file uses with different tax IDs: such a row is matched by
 * its tax ID only.
 */
export function noteSeveralTaxIds(
  index: ContactIndex,
  clients: { name: string; taxId?: string }[],
): void {
  const byKey = new Map<string, TaxId[]>();
  for (const client of clients) {
    const taxId = readTaxId(client.taxId ?? "", null, index.orgCountry);
    if (!taxId) continue;
    const key = contactNameKey(client.name);
    const list = byKey.get(key) ?? [];
    list.push(taxId);
    byKey.set(key, list);
  }
  for (const [key, list] of byKey) {
    const first = list[0];
    if (list.some((id) => !sameTaxId(first, id))) index.severalTaxIds.add(key);
  }
}

/** Inserts the client and stores its tax ID, with or without an import key. */
async function insertClient(
  tx: Db,
  orgId: string,
  orgCountry: string,
  client: { name: string; taxId?: string },
  stated: string,
  taxId: TaxId | null,
  key: string | null,
): Promise<string> {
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
  if (!landed) return "";
  if (key) {
    await addImportedTaxFields(
      tx,
      orgId,
      orgCountry,
      [{ id: landed.id, key }],
      [{ importIdempotencyKey: key, __vatNumber: taxId ? stated : null }],
    );
  } else {
    await addContactTaxFields(
      tx,
      orgId,
      landed.id,
      { vatNumber: taxId ? stated : null },
      orgCountry,
    );
  }
  return landed.id;
}

type Client = { name: string; taxId?: string };

export type Refusal =
  | "ambiguous"
  | "taxIdDiffers"
  | "notFound"
  | "taxIdUnreadable"
  | "taxIdsInFile";

/** Which contact a customer row means. The import and its preview both ask here. */
export function decideContact(
  index: ContactIndex,
  client: Client,
  create: boolean,
):
  | { contact: SavedContact }
  | { refused: Refusal; names: string[] }
  | { create: { stated: string; taxId: TaxId | null } } {
  const stated = client.taxId?.trim() ?? "";
  if (stated && canonicalTaxId(stated, null, null) === null)
    return { refused: "taxIdUnreadable", names: [] };
  const taxId = stated ? readTaxId(stated, null, index.orgCountry) : null;
  const match = findContact(index, client.name, taxId);
  if (match.kind === "found") return { contact: match.contact };
  if (match.kind === "ambiguous")
    return {
      refused: "ambiguous",
      names: match.contacts.map((c) => c.displayName),
    };
  if (match.kind === "taxIdDiffers")
    return { refused: "taxIdDiffers", names: [match.contact.displayName] };
  if (match.kind === "taxIdsInFile")
    return { refused: "taxIdsInFile", names: [] };
  return create
    ? { create: { stated, taxId } }
    : { refused: "notFound", names: [] };
}

/**
 * Add a created contact to the index only AFTER the transaction commits; this
 * never changes the index.
 */
export async function contactFor(
  tx: Db,
  index: ContactIndex,
  orgId: string,
  client: Client,
  create: boolean,
): Promise<
  { id: string; added?: SavedContact } | { refused: Refusal; names: string[] }
> {
  const decided = decideContact(index, client, create);
  if ("contact" in decided) return { id: decided.contact.id };
  if ("refused" in decided) return decided;
  const { stated, taxId } = decided.create;
  const key = computeIdempotencyKey([
    orgId,
    "auto-contact",
    contactNameKey(client.name),
    taxId?.number ?? "",
  ]);
  const landed = await insertClient(
    tx,
    orgId,
    index.orgCountry,
    client,
    stated,
    taxId,
    key,
  );
  if (landed)
    return {
      id: landed,
      added: {
        id: landed,
        displayName: client.name,
        type: "client",
        taxIds: taxId ? [taxId] : [],
      },
    };
  const [{ id }] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(eq(contacts.orgId, orgId), eq(contacts.importIdempotencyKey, key)),
    );
  const [stale] = await savedContacts(tx, orgId, index.orgCountry, id);
  // The contact under this key may have been changed since: does it still match the row?
  const alone: ContactIndex = {
    orgCountry: index.orgCountry,
    byKey: new Map(),
    byTax: new Map(),
    severalTaxIds: new Set(),
  };
  if (stale) indexContact(alone, stale);
  const recheck = findContact(alone, client.name, taxId);
  if (recheck.kind === "found" && stale)
    return { id: recheck.contact.id, added: stale };
  const newId = await insertClient(
    tx,
    orgId,
    index.orgCountry,
    client,
    stated,
    taxId,
    null,
  );
  return {
    id: newId,
    added: {
      id: newId,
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

/**
 * Claims a contacts-file row's name: false when a contact of it is saved or
 * earlier in the file. Another tax ID is another contact.
 */
export function takeContactName(
  index: ContactIndex,
  name: string,
  rawTaxId: string,
): boolean {
  const taxId = readTaxId(rawTaxId, null, index.orgCountry);
  const known = (index.byKey.get(contactNameKey(name)) ?? []).some(
    (c) =>
      !taxId || !c.taxIds.length || c.taxIds.some((t) => sameTaxId(t, taxId)),
  );
  if (known) return false;
  const taxIds = taxId ? [taxId] : [];
  indexContact(index, { id: "", displayName: name, type: "client", taxIds });
  return true;
}

/** The saved contact for a name and tax ID: the tax ID first, then the name. */
export function findContact(
  index: ContactIndex,
  name: string,
  taxId: TaxId | null,
  role: keyof typeof CANDIDATES = "customer",
): Match {
  const candidates = CANDIDATES[role];
  const withTaxId = candidates(
    taxId
      ? (index.byTax.get(taxId.number) ?? []).filter((c) =>
          c.taxIds.some((t) => sameTaxId(t, taxId)),
        )
      : [],
  );
  const sameKey = candidates(index.byKey.get(contactNameKey(name)) ?? []);
  if (withTaxId.length === 0 && index.severalTaxIds.has(contactNameKey(name)))
    return { kind: "taxIdsInFile" };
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
