import { and, eq, inArray } from "drizzle-orm";
import {
  contacts,
  creditNotes,
  expenses,
  invoices,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { contactNameKey, normalizeTaxId } from "@/lib/documents";
import { lockOrgWork } from "@/lib/tenancy";
import { computeIdempotencyKey } from "./core/idempotency";
import { isRowError } from "./core/runner";
import type { RowResult } from "./core/types";

type Row = RowResult<Record<string, unknown>>;
type Live = Exclude<Row, { kind: "blocked" }>;

interface SavedContact {
  id: string;
  displayName: string;
  vatNumber: string | null;
  type: "client" | "supplier" | "both";
  importIdempotencyKey: string | null;
}

/** The texts of the rows a contact refuses. */
export interface ContactTexts {
  notCreated: string;
  ambiguous: (name: string, contacts: string) => string;
  taxIdDiffers: (name: string, contact: string) => string;
  taxIdsInFile: (name: string) => string;
}

type Match =
  | { kind: "found"; contact: SavedContact }
  | { kind: "ambiguous"; contacts: SavedContact[] }
  | { kind: "taxIdDiffers"; contact: SavedContact }
  | { kind: "none" };

// The key of the contact an earlier import made for a name.
const autoKey = (orgId: string, name: string) =>
  computeIdempotencyKey([orgId, "auto-contact", name.toLowerCase()]);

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

/** The organisation's contacts, indexed once so a row costs a map lookup. */
async function loadIndex(tx: Db, orgId: string) {
  const [org] = await tx
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const saved = await tx
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      vatNumber: contacts.vatNumber,
      type: contacts.type,
      importIdempotencyKey: contacts.importIdempotencyKey,
    })
    .from(contacts)
    .where(eq(contacts.orgId, orgId));
  const taxOf = new Map<SavedContact, string>();
  const byKey = new Map<string, SavedContact[]>();
  const byTax = new Map<string, SavedContact[]>();
  const byImportKey = new Map<string, SavedContact>();
  for (const c of saved) {
    taxOf.set(
      c,
      c.vatNumber
        ? usableTaxId(normalizeTaxId(c.vatNumber, org?.countryCode))
        : "",
    );
    const key = contactNameKey(c.displayName);
    byKey.set(key, [...(byKey.get(key) ?? []), c]);
    const taxId = taxOf.get(c);
    if (taxId) byTax.set(taxId, [...(byTax.get(taxId) ?? []), c]);
    if (c.importIdempotencyKey) byImportKey.set(c.importIdempotencyKey, c);
  }
  return {
    byKey,
    byTax,
    byImportKey,
    tax: (c: SavedContact) => taxOf.get(c) ?? "",
    taxOfText: (raw: string) =>
      usableTaxId(normalizeTaxId(raw, org?.countryCode)),
  };
}

const blocked = (
  r: { rowNumber: number },
  fileRows: Record<string, string>[],
  text: string,
): Row => ({
  kind: "blocked",
  rowNumber: r.rowNumber,
  raw: fileRows[r.rowNumber - 2] ?? {},
  messages: [text],
});

const names = (list: SavedContact[]) =>
  list.map((c) => `"${c.displayName}"`).join(", ");

// A supplier-only contact is a customer of last resort.
const customersFirst = (list: SavedContact[]) =>
  list.some((c) => c.type !== "supplier")
    ? list.filter((c) => c.type !== "supplier")
    : list;

/** The contact of each document or expense that is already saved, by key. */
export async function savedRowKeys(
  tx: Db,
  entityKey: string,
  orgId: string,
  rows: Row[],
): Promise<Map<string, string | null>> {
  const table =
    entityKey === "invoices"
      ? invoices
      : entityKey === "credit-notes"
        ? creditNotes
        : expenses;
  const keys = [
    ...new Set(
      rows.flatMap((r) => (r.kind === "blocked" ? [] : [r.idempotencyKey])),
    ),
  ];
  const found = new Map<string, string | null>();
  for (let i = 0; i < keys.length; i += 5000) {
    const part = await tx
      .select({ key: table.importIdempotencyKey, contactId: table.contactId })
      .from(table)
      .where(
        and(
          eq(table.orgId, orgId),
          inArray(table.importIdempotencyKey, keys.slice(i, i + 5000)),
        ),
      );
    for (const p of part) if (p.key) found.set(p.key, p.contactId);
  }
  return found;
}

type Stub = { key: string; stub: typeof contacts.$inferInsert };

function memoised<K, V>(fn: (k: K) => V): (k: K) => V {
  const kept = new Map<K, V>();
  return (k) => {
    if (!kept.has(k)) kept.set(k, fn(k));
    return kept.get(k) as V;
  };
}

// An id no contact has: a saved document never matches it.
const NO_CONTACT = "00000000-0000-0000-0000-000000000000";

type Index = Awaited<ReturnType<typeof loadIndex>>;

const nameOf = (r: Live) => (r.data.contactName as string | undefined) ?? "";
const ownVat = (r: Live) =>
  ((r.data.contactVatNumber as string | undefined) ?? "").trim();

// The tax ID of a row: its own, else the first one a row of its document gives.
function documentTaxIds(rows: Row[], taxOf: (raw: string) => string) {
  const numberOf = (r: Live) =>
    String(r.data.invoiceNumber ?? r.data.creditNoteNumber ?? "")
      .trim()
      .toLowerCase();
  const first = new Map<string, string>();
  for (const r of rows) {
    if (r.kind === "blocked" || !numberOf(r)) continue;
    if (!first.get(numberOf(r)) && taxOf(ownVat(r))) {
      first.set(numberOf(r), ownVat(r));
    }
  }
  return (r: Live) =>
    taxOf(ownVat(r)) ? ownVat(r) : (first.get(numberOf(r)) ?? "");
}

// The saved contact for a name and tax ID: by name key, else the contact an
// earlier import made for this name. Answers are kept per name and tax ID.
function matcherOf(
  index: Index,
  orgId: string,
  keyOf: (name: string) => string,
) {
  const known = new Map<string, Match>();
  return (name: string, vat: string): Match => {
    const id = `${name}\u001f${vat}`;
    const kept = known.get(id);
    if (kept) return kept;
    const taxId = vat ? index.taxOfText(vat) : "";
    let match = matchContact(
      customersFirst(index.byTax.get(taxId) ?? []),
      customersFirst(index.byKey.get(keyOf(name)) ?? []),
      name,
      taxId,
      index.tax,
    );
    const earlier = index.byImportKey.get(autoKey(orgId, name));
    if (match.kind === "none" && earlier) {
      const own = index.tax(earlier);
      match =
        taxId && own && own !== taxId
          ? { kind: "taxIdDiffers", contact: earlier }
          : { kind: "found", contact: earlier };
    }
    known.set(id, match);
    return match;
  };
}

// The refusal of a row whose saved contact cannot be used, else null.
function refusalOf(
  match: Match,
  r: Live,
  fileRows: Record<string, string>[],
  texts: ContactTexts,
): Row | null {
  const name = nameOf(r);
  if (match.kind === "ambiguous") {
    return blocked(r, fileRows, texts.ambiguous(name, names(match.contacts)));
  }
  if (match.kind === "taxIdDiffers") {
    return blocked(
      r,
      fileRows,
      texts.taxIdDiffers(name, match.contact.displayName),
    );
  }
  return null;
}

// The contacts to create for rows no saved contact matches: one per tax ID, the
// first spelling wins. A row without one joins the only tax ID its name has in
// the file, else its own name group; a name with several tax IDs is refused.
function planNewContacts(
  index: Index,
  orgId: string,
  unmatched: Live[],
  vatOf: (r: Live) => string,
  keyOf: (name: string) => string,
) {
  const groups = new Map<string, Live[]>();
  const groupOf = new Map<Live, string>();
  const conflicts = new Set<Live>();
  const add = (id: string, r: Live) => {
    groups.set(id, [...(groups.get(id) ?? []), r]);
    groupOf.set(r, id);
  };
  const taxesOfName = new Map<string, Set<string>>();
  const bare: Live[] = [];
  for (const r of unmatched) {
    const taxId = vatOf(r) ? index.taxOfText(vatOf(r)) : "";
    if (!taxId) bare.push(r);
    else {
      add(`t:${taxId}`, r);
      const set = taxesOfName.get(keyOf(nameOf(r))) ?? new Set<string>();
      taxesOfName.set(keyOf(nameOf(r)), set.add(taxId));
    }
  }
  for (const r of bare) {
    const taxes = taxesOfName.get(keyOf(nameOf(r)));
    if (!taxes) add(`n:${keyOf(nameOf(r))}`, r);
    else if (taxes.size === 1) add(`t:${[...taxes][0]}`, r);
    else conflicts.add(r);
  }
  const used = new Set<string>();
  const stubs: Stub[] = [];
  for (const [key, group] of groups) {
    const first = nameOf(group[0]);
    const plain = autoKey(orgId, first);
    const importKey =
      used.has(plain) || index.byImportKey.has(plain)
        ? computeIdempotencyKey([plain, key])
        : plain;
    used.add(importKey);
    stubs.push({
      key,
      stub: {
        orgId,
        type: "client",
        classification: "business",
        displayName: first,
        vatNumber: group.map(vatOf).find(index.taxOfText) ?? null,
        importIdempotencyKey: importKey,
      },
    });
  }
  return { stubs, groupOf, conflicts };
}

/**
 * Sets `__contactId` on the rows of invoices and credit notes. Names are one
 * name by `contactNameKey`. A missing contact is created with the first
 * spelling and tax ID of the file, or the row is blocked. Lookup and creation
 * run under the lock contact imports take, so two files at once make one
 * contact. The tax ID of a document is the first one its rows give. A row
 * whose key is in `alreadySaved` never creates a contact and is never refused.
 */
export async function resolveInvoiceContacts(
  tx: Db,
  orgId: string,
  rows: Row[],
  autoCreate: boolean,
  fileRows: Record<string, string>[],
  texts: ContactTexts,
  alreadySaved: Map<string, string | null> = new Map(),
): Promise<Row[]> {
  if (!rows.some((r) => r.kind !== "blocked" && nameOf(r))) return rows;
  await lockOrgWork(tx, "import:contact", orgId);
  const index = await loadIndex(tx, orgId);
  const vatOf = documentTaxIds(rows, index.taxOfText);
  const keyOf = memoised(contactNameKey);
  const matchRow = matcherOf(index, orgId, keyOf);

  const matches = new Map<Live, Match>();
  const taxIdsOf = new Map<string, Set<string>>();
  const unmatched: Live[] = [];
  for (const r of rows) {
    if (r.kind === "blocked" || !nameOf(r)) continue;
    const vat = vatOf(r);
    const match = matchRow(nameOf(r), vat);
    matches.set(r, match);
    if (alreadySaved.has(r.idempotencyKey)) continue;
    const taxId = vat ? index.taxOfText(vat) : "";
    if (match.kind === "found" && taxId && !index.tax(match.contact)) {
      const id = match.contact.id;
      taxIdsOf.set(id, (taxIdsOf.get(id) ?? new Set()).add(taxId));
    }
    if (match.kind === "none") unmatched.push(r);
  }

  const plan = planNewContacts(index, orgId, unmatched, vatOf, keyOf);
  const created = await insertStubs(tx, autoCreate ? plan.stubs : []);

  const withContact = (r: Live, id: string): Row => ({
    ...r,
    data: { ...r.data, __contactId: id },
  });
  return rows.map((r) => {
    if (r.kind === "blocked" || !nameOf(r)) return r;
    const name = nameOf(r);
    const saved = alreadySaved.has(r.idempotencyKey);
    const match = matches.get(r)!;
    if (match.kind === "found") {
      const taxIds = taxIdsOf.get(match.contact.id);
      return !saved && taxIds && taxIds.size > 1
        ? blocked(r, fileRows, texts.taxIdsInFile(name))
        : withContact(r, match.contact.id);
    }
    if (saved) {
      // Skipped as saved, but its header insert needs a contact, and the
      // repair compares it with the saved one: only a contact the file really
      // names may equal it.
      const own = alreadySaved.get(r.idempotencyKey);
      const named =
        match.kind === "ambiguous" && match.contacts.some((c) => c.id === own)
          ? own
          : NO_CONTACT;
      return withContact(r, named ?? NO_CONTACT);
    }
    const refused = refusalOf(match, r, fileRows, texts);
    if (refused) return refused;
    if (plan.conflicts.has(r)) {
      return blocked(r, fileRows, texts.taxIdsInFile(name));
    }
    const id = created.get(plan.groupOf.get(r) ?? "");
    if (id === null) return blocked(r, fileRows, texts.notCreated);
    if (id) return withContact(r, id);
    return {
      kind: "blocked",
      rowNumber: r.rowNumber,
      raw: { contactName: name },
      messages: [
        `contactName: contact "${name}" not found in this org. Toggle "Create missing contacts automatically" in the Map step, or create it via /import/contacts first.`,
      ],
    };
  });
}

// Inserts the contacts in batches. A batch the database refuses (a value too
// long for a column) is retried one by one, so one bad contact does not fail
// the file: its name key maps to null.
async function insertStubs(
  tx: Db,
  stubs: Stub[],
): Promise<Map<string, string | null>> {
  const ids = new Map<string, string | null>();
  for (let i = 0; i < stubs.length; i += 1000) {
    const batch = stubs.slice(i, i + 1000);
    try {
      const rows = await tx.transaction((sp) =>
        sp
          .insert(contacts)
          .values(batch.map((b) => b.stub))
          .returning({
            id: contacts.id,
            importKey: contacts.importIdempotencyKey,
          }),
      );
      const byImportKey = new Map(rows.map((r) => [r.importKey, r.id]));
      for (const b of batch) {
        ids.set(
          b.key,
          byImportKey.get(b.stub.importIdempotencyKey ?? "") ?? null,
        );
      }
      continue;
    } catch (err) {
      if (!isRowError(err)) throw err;
    }
    for (const b of batch) {
      try {
        const [row] = await tx.transaction((sp) =>
          sp.insert(contacts).values(b.stub).returning({ id: contacts.id }),
        );
        ids.set(b.key, row.id);
      } catch (err) {
        if (!isRowError(err)) throw err;
        ids.set(b.key, null);
      }
    }
  }
  return ids;
}

/**
 * Sets `__contactId` on expense rows whose supplier is a saved supplier (or
 * both) by the same name rule. A supplier with another tax ID, a client-only
 * contact or no match leaves the expense with its text and no link; several
 * matches block the row. No contact is created. A row whose key is in
 * `alreadySaved` is never refused.
 */
export async function linkExpenseSuppliers(
  tx: Db,
  orgId: string,
  rows: Row[],
  fileRows: Record<string, string>[],
  texts: ContactTexts,
  alreadySaved: Map<string, string | null> = new Map(),
): Promise<Row[]> {
  if (!rows.some((r) => r.kind !== "blocked" && r.data.supplierName)) {
    return rows;
  }
  const index = await loadIndex(tx, orgId);
  const keyOf = memoised(contactNameKey);
  return rows.map((r) => {
    if (r.kind === "blocked") return r;
    const name = (r.data.supplierName as string | undefined) ?? "";
    if (!name) return r;
    const vat = ((r.data.supplierVat as string | undefined) ?? "").trim();
    const taxId = vat ? index.taxOfText(vat) : "";
    const suppliers = (list: SavedContact[] = []) =>
      list.filter((c) => c.type !== "client");
    const match = matchContact(
      suppliers(index.byTax.get(taxId)),
      suppliers(index.byKey.get(keyOf(name))),
      name,
      taxId,
      index.tax,
    );
    if (match.kind === "ambiguous" && !alreadySaved.has(r.idempotencyKey)) {
      return blocked(r, fileRows, texts.ambiguous(name, names(match.contacts)));
    }
    if (match.kind !== "found") return r;
    return { ...r, data: { ...r.data, __contactId: match.contact.id } };
  });
}
