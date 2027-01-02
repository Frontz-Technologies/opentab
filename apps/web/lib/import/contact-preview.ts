import { and, eq, isNotNull } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { SALE_KINDS } from "./batch";
import { decideSupplier, supplierNames } from "./bills/supplier";
import type { ImportMessage, RowResult } from "./core/types";
import {
  decideContact,
  indexContact,
  loadContactIndex,
  noteSeveralTaxIds,
  type ContactIndex,
  type Refusal,
  type SavedContact,
} from "./sales/contacts";
import { groupSaleRows } from "./sales/group";
import { saleRefusal } from "./sales/refusal";
import { planSales } from "./sales/run";
import type { SaleKind } from "./sales/input";
import { checkSale, findNumber, loadNumberIndex } from "./sales/write";

interface PreviewInput {
  orgId: string;
  entityKey: string;
  rows: RowResult<Record<string, unknown>>[];
  createContacts: boolean;
  pricesIncludeTax: boolean;
}

type Kept = Extract<PreviewInput["rows"][number], { data: unknown }>;

const spelled = (key: string, name: string, contact: string) => ({
  key,
  values: { name, contact },
});

// Lines of rows that will not be imported are shown first.
interface Lines {
  refused: ImportMessage[];
  other: ImportMessage[];
}

const WILL_REFUSE: Record<Refusal, string> = {
  ambiguous: "contactPreviewAmbiguous",
  taxIdDiffers: "contactPreviewTaxIdDiffers",
  notFound: "contactPreviewUnknown",
  taxIdUnreadable: "contactPreviewTaxIdUnreadable",
  taxIdsInFile: "contactPreviewTaxIdsInFile",
};

/** The keys of every document imported before, read once for all rows. */
async function importedKeys(db: Db, orgId: string): Promise<Set<string>> {
  const rows = await db
    .select({ key: documents.importIdempotencyKey })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        isNotNull(documents.importIdempotencyKey),
      ),
    );
  return new Set(rows.map((r) => r.key!));
}

function billLines(
  index: ContactIndex,
  rows: PreviewInput["rows"],
  imported: Set<string>,
): Lines {
  const out: Lines = { refused: [], other: [] };
  noteSeveralTaxIds(index, supplierNames(rows));
  for (const row of rows) {
    if (row.kind === "blocked" || imported.has(row.idempotencyKey)) continue;
    const supplier = decideSupplier(index, row.data);
    if (!supplier) continue;
    const { name } = supplier;
    if (supplier.kind === "found") {
      const contact = supplier.contact.displayName;
      if (contact !== name)
        out.other.push(spelled("contactPreviewMatched", name, contact));
    } else if (supplier.kind === "taxIdDiffers") {
      const contact = supplier.contact.displayName;
      out.other.push(spelled("contactPreviewOtherTaxId", name, contact));
    } else if (supplier.kind === "taxIdsInFile") {
      out.other.push({ key: "contactPreviewNotLinked", values: { name } });
    } else {
      const contacts = supplier.contacts.map((c) => c.displayName).join(", ");
      const values = { name, contacts };
      out.refused.push({ key: "contactPreviewAmbiguous", values });
    }
  }
  return out;
}

async function saleLines(
  db: Db,
  input: PreviewInput,
  kind: SaleKind,
  index: ContactIndex,
  imported: Set<string>,
): Promise<Lines> {
  const { orgId, createContacts } = input;
  const plan = planSales(orgId, kind, input.rows);
  noteSeveralTaxIds(index, plan.clients);
  const numbers = await loadNumberIndex(db, orgId, kind);
  const kept = input.rows.filter((r): r is Kept => r.kind !== "blocked");
  const field = kind === "invoice" ? "invoiceNumber" : "creditNoteNumber";
  // Contacts the import would create, as it would find them again.
  const fresh = new Set<SavedContact>();
  const out: Lines = { refused: [], other: [] };
  for (const group of groupSaleRows(kept, field)) {
    const name = String(group.header.contactName);
    const taxId = group.header.contactVatNumber as string | undefined;
    const decided = decideContact(index, { name, taxId }, createContacts);
    if ("contact" in decided && decided.contact.displayName === name) continue;
    // A document saved already, or refused before its contact, asks for none.
    if (imported.has(plan.keys.get(group.rowNumbers[0])!)) continue;
    if (group.number !== null && findNumber(numbers, group.number)) continue;
    try {
      checkSale(group, input.pricesIncludeTax);
    } catch (e) {
      if (saleRefusal(e, group)) continue;
      throw e;
    }
    if ("refused" in decided) {
      const values = { name, contacts: decided.names.join(", ") };
      out.refused.push({ key: WILL_REFUSE[decided.refused], values });
    } else if ("create" in decided) {
      const id = `new:${fresh.size}`;
      const taxIds = decided.create.taxId ? [decided.create.taxId] : [];
      const added = { id, displayName: name, type: "client" as const, taxIds };
      indexContact(index, added);
      fresh.add(added);
    } else {
      const key = fresh.has(decided.contact)
        ? "contactPreviewNew"
        : "contactPreviewMatched";
      out.other.push(spelled(key, name, decided.contact.displayName));
    }
  }
  return out;
}

/**
 * What the import would do with each spelling that is not its contact's own,
 * and each row a contact refuses. Reads only; each line once.
 */
export async function previewContacts(
  db: Db,
  input: PreviewInput,
): Promise<ImportMessage[]> {
  const index = await loadContactIndex(db, input.orgId);
  const imported = await importedKeys(db, input.orgId);
  const kind = SALE_KINDS[input.entityKey];
  const { refused, other } = kind
    ? await saleLines(db, input, kind, index, imported)
    : billLines(index, input.rows, imported);
  const lines = [...refused, ...other];
  return [...new Map(lines.map((m) => [JSON.stringify(m), m])).values()];
}
