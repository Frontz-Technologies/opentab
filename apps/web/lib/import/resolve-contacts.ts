import { eq } from "drizzle-orm";
import { contacts, organisations } from "@opentab/db/schema";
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

/**
 * Finds the saved contact for a name. Among contacts with the same name key:
 * one with the row's tax ID, then the one with the same spelling, then the only
 * one; several left is ambiguous. A contact whose tax ID differs from the
 * row's is no match.
 */
export function matchContact(
  saved: SavedContact[],
  name: string,
  taxId: string,
  tax: (raw: string) => string,
): Match {
  const key = contactNameKey(name);
  const sameKey = saved.filter((c) => contactNameKey(c.displayName) === key);
  if (sameKey.length === 0) return { kind: "none" };
  const withTaxId = taxId
    ? sameKey.filter((c) => c.vatNumber && tax(c.vatNumber) === taxId)
    : [];
  const pool = withTaxId.length > 0 ? withTaxId : sameKey;
  const spelled = pool.filter((c) => c.displayName === name);
  const contact =
    spelled.length === 1 ? spelled[0] : pool.length === 1 ? pool[0] : null;
  if (!contact) return { kind: "ambiguous", contacts: pool };
  const own = contact.vatNumber ? tax(contact.vatNumber) : "";
  return taxId && own && own !== taxId
    ? { kind: "taxIdDiffers", contact }
    : { kind: "found", contact };
}

async function loadContext(tx: Db, orgId: string) {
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
  const tax = (raw: string) => normalizeTaxId(raw, org?.countryCode);
  return { saved, tax };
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

/** The spelling and tax ID of a row, as the file wrote them. */
function rowIdentity(r: Live) {
  return {
    name: (r.data.contactName as string | undefined) ?? "",
    vat: ((r.data.contactVatNumber as string | undefined) ?? "").trim(),
  };
}

/**
 * Sets `__contactId` on the rows of invoices and credit notes. Names are one
 * name by `contactNameKey`. A missing contact is created with the first
 * spelling and tax ID of the file, or the row is blocked. Lookup and creation
 * run under the lock contact imports take, so two files at once make one
 * contact.
 */
export async function resolveInvoiceContacts(
  tx: Db,
  orgId: string,
  rows: Row[],
  autoCreate: boolean,
  fileRows: Record<string, string>[],
  texts: ContactTexts,
): Promise<Row[]> {
  if (!rows.some((r) => r.kind !== "blocked" && rowIdentity(r).name)) {
    return rows;
  }
  await lockOrgWork(tx, "import:contact", orgId);
  const { saved, tax } = await loadContext(tx, orgId);

  // Spellings no saved contact matches, grouped by name key.
  const groups = new Map<string, Live[]>();
  const matches = new Map<Live, Match>();
  for (const r of rows) {
    if (r.kind === "blocked") continue;
    const { name, vat } = rowIdentity(r);
    if (!name) continue;
    const match = matchContact(saved, name, tax(vat), tax);
    matches.set(r, match);
    if (match.kind !== "none") continue;
    const key = contactNameKey(name);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const created = new Map<string, string>();
  const refused = new Set<string>();
  const inFileConflict = new Set<string>();
  for (const [key, group] of groups) {
    // A contact an earlier import made for one of these spellings.
    const earlier = group
      .map((r) =>
        saved.find(
          (c) => c.importIdempotencyKey === autoKey(orgId, rowIdentity(r).name),
        ),
      )
      .find(Boolean);
    const ids = new Set(
      group.map((r) => tax(rowIdentity(r).vat)).filter(Boolean),
    );
    if (earlier) {
      for (const r of group) {
        const id = tax(rowIdentity(r).vat);
        const own = earlier.vatNumber ? tax(earlier.vatNumber) : "";
        matches.set(
          r,
          id && own && id !== own
            ? { kind: "taxIdDiffers", contact: earlier }
            : { kind: "found", contact: earlier },
        );
      }
      continue;
    }
    if (ids.size > 1) {
      inFileConflict.add(key);
      continue;
    }
    if (!autoCreate) continue;
    const first = rowIdentity(group[0]);
    const vat = group.map((r) => rowIdentity(r).vat).find(Boolean);
    const id = await insertStub(tx, {
      orgId,
      type: "client",
      classification: "business",
      displayName: first.name,
      vatNumber: vat ?? null,
      importIdempotencyKey: autoKey(orgId, first.name),
    });
    if (id) created.set(key, id);
    else refused.add(key);
  }

  return rows.map((r) => {
    if (r.kind === "blocked") return r;
    const { name } = rowIdentity(r);
    if (!name) return r;
    const match = matches.get(r)!;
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
    if (match.kind === "found") {
      return { ...r, data: { ...r.data, __contactId: match.contact.id } };
    }
    const key = contactNameKey(name);
    if (inFileConflict.has(key)) {
      return blocked(r, fileRows, texts.taxIdsInFile(name));
    }
    if (refused.has(key)) return blocked(r, fileRows, texts.notCreated);
    const id = created.get(key);
    if (!id) {
      return {
        kind: "blocked",
        rowNumber: r.rowNumber,
        raw: { contactName: name },
        messages: [
          `contactName: contact "${name}" not found in this org. Toggle "Create missing contacts automatically" in the Map step, or create it via /import/contacts first.`,
        ],
      };
    }
    return { ...r, data: { ...r.data, __contactId: id } };
  });
}

// Inserts one contact; a value the database refuses (too long for a column)
// returns null so the rest of the file still imports.
async function insertStub(
  tx: Db,
  stub: typeof contacts.$inferInsert,
): Promise<string | null> {
  try {
    return await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(contacts)
        .values(stub)
        .returning({ id: contacts.id });
      return row.id;
    });
  } catch (err) {
    if (!isRowError(err)) throw err;
    return null;
  }
}

/**
 * Sets `__contactId` on expense rows whose supplier is a saved supplier (or
 * both) by the same name rule. A supplier with another tax ID, a client-only
 * contact or no match leaves the expense with its text and no link; several
 * matches block the row. No contact is created.
 */
export async function linkExpenseSuppliers(
  tx: Db,
  orgId: string,
  rows: Row[],
  fileRows: Record<string, string>[],
  texts: ContactTexts,
): Promise<Row[]> {
  if (!rows.some((r) => r.kind !== "blocked" && r.data.supplierName)) {
    return rows;
  }
  const { saved, tax } = await loadContext(tx, orgId);
  const suppliers = saved.filter((c) => c.type !== "client");
  return rows.map((r) => {
    if (r.kind === "blocked") return r;
    const name = (r.data.supplierName as string | undefined) ?? "";
    if (!name) return r;
    const vat = ((r.data.supplierVat as string | undefined) ?? "").trim();
    const match = matchContact(suppliers, name, tax(vat), tax);
    if (match.kind === "ambiguous") {
      return blocked(r, fileRows, texts.ambiguous(name, names(match.contacts)));
    }
    if (match.kind !== "found") return r;
    return { ...r, data: { ...r.data, __contactId: match.contact.id } };
  });
}
