import type { Db } from "@opentab/db";
import { SALE_KINDS } from "./batch";
import { isReplay } from "./bills/write";
import { decideSupplier } from "./bills/supplier";
import type { ImportMessage, RowResult } from "./core/types";
import {
  decideContact,
  indexContact,
  loadContactIndex,
  noteSeveralTaxIds,
  type ContactIndex,
  type SavedContact,
} from "./sales/contacts";
import { groupSaleRows } from "./sales/group";
import { saleRefusal } from "./sales/refusal";
import { planSales } from "./sales/run";
import type { SaleKind } from "./sales/input";
import { checkSale, contactRefusal, loadNumberIndex } from "./sales/write";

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

async function billMessages(
  db: Db,
  orgId: string,
  index: ContactIndex,
  rows: Kept[],
): Promise<ImportMessage[]> {
  const out: ImportMessage[] = [];
  for (const row of rows) {
    const supplier = decideSupplier(index, row.data);
    if (!supplier) continue;
    const { name } = supplier;
    if (supplier.kind === "found") {
      const contact = supplier.contact.displayName;
      if (contact !== name)
        out.push(spelled("contactPreviewMatched", name, contact));
    } else if (supplier.kind === "taxIdDiffers") {
      const contact = supplier.contact.displayName;
      out.push(spelled("contactPreviewOtherTaxId", name, contact));
    } else if (!(await isReplay(db, orgId, row.idempotencyKey))) {
      const contacts = supplier.contacts.map((c) => c.displayName).join(", ");
      out.push({ key: "errorContactAmbiguous", values: { name, contacts } });
    }
  }
  return out;
}

async function saleMessages(
  db: Db,
  input: PreviewInput,
  kind: SaleKind,
  index: ContactIndex,
): Promise<ImportMessage[]> {
  const { orgId, createContacts } = input;
  const plan = planSales(orgId, kind, input.rows);
  noteSeveralTaxIds(index, plan.clients);
  const numbers = await loadNumberIndex(db, orgId, kind);
  const kept = input.rows.filter((r): r is Kept => r.kind !== "blocked");
  const field = kind === "invoice" ? "invoiceNumber" : "creditNoteNumber";
  // Contacts the import would create, as it would find them again.
  const fresh = new Set<SavedContact>();
  const out: ImportMessage[] = [];
  for (const group of groupSaleRows(kept, field)) {
    const name = String(group.header.contactName);
    const taxId = group.header.contactVatNumber as string | undefined;
    const decided = decideContact(index, { name, taxId }, createContacts);
    if ("contact" in decided && decided.contact.displayName === name) continue;
    // A document refused earlier, or saved already, never asks for a contact.
    try {
      const { stored } = await checkSale(db, {
        ...input,
        kind,
        group,
        key: plan.keys.get(group.rowNumbers[0])!,
        exchangeRate: "",
        index,
        numbers,
        invoices: new Map(),
      });
      if (stored) continue;
    } catch (e) {
      if (saleRefusal(e, group)) continue;
      throw e;
    }
    if ("refused" in decided) out.push(contactRefusal(name, decided));
    else if ("create" in decided) {
      const id = `new:${fresh.size}`;
      const taxIds = decided.create.taxId ? [decided.create.taxId] : [];
      const added = { id, displayName: name, type: "client" as const, taxIds };
      indexContact(index, added);
      fresh.add(added);
    } else {
      const key = fresh.has(decided.contact)
        ? "contactPreviewNew"
        : "contactPreviewMatched";
      out.push(spelled(key, name, decided.contact.displayName));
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
  const kind = SALE_KINDS[input.entityKey];
  const messages = kind
    ? await saleMessages(db, input, kind, index)
    : await billMessages(
        db,
        input.orgId,
        index,
        input.rows.filter((r): r is Kept => r.kind !== "blocked"),
      );
  return [...new Map(messages.map((m) => [JSON.stringify(m), m])).values()];
}
