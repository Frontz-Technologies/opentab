import { and, eq, type SQL } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { contactNameKey, normalizeDocumentNumber } from "./normalize-number";
import { documentTaxIdKey } from "./tax-id-key";

/** Who a bill is from, as far as it says. */
export interface Supplier {
  counterpartyName?: string | null;
  counterpartyTaxId?: string | null;
  counterpartyCountry?: string | null;
}

/**
 * The organisation's bills of one supplier that `where` picks. The tax ID
 * decides where both have one, else the name. None for a nameless supplier.
 */
export async function billsOfSupplier(
  db: Db,
  orgId: string,
  supplier: Supplier,
  where: SQL | undefined,
) {
  const { counterpartyName: name, counterpartyTaxId: taxId } = supplier;
  if (!name && !taxId) return [];
  const [org] = await db
    .select({ country: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const taxKey = (id: string, country?: string | null) =>
    documentTaxIdKey(id, country, org?.country);
  const rows = await db
    .select({
      name: documents.counterpartyName,
      taxId: documents.counterpartyTaxId,
      country: documents.counterpartyCountry,
      number: documents.number,
      issueDate: documents.issueDate,
      payableTotal: documents.payableTotal,
    })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.kind, "bill"), where));
  return rows.filter((bill) =>
    bill.taxId && taxId
      ? taxKey(bill.taxId, bill.country) ===
        taxKey(taxId, supplier.counterpartyCountry)
      : !!name && contactNameKey(bill.name ?? "") === contactNameKey(name),
  );
}

/** Whether two numbers are one, however they are spaced or written. */
export const sameNumber = (a: string, b: string): boolean =>
  normalizeDocumentNumber(a) === normalizeDocumentNumber(b);
