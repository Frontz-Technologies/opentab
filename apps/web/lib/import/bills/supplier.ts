import { canonicalTaxId } from "@/lib/contacts";
import { cellText } from "../core/cell-text";
import type { RowResult } from "../core/types";
import { findContact, readTaxId, type ContactIndex } from "../sales/contacts";

export interface SupplierName {
  name: string;
  taxId: string;
}

/** The named suppliers of the rows, for the one-name-several-tax-IDs rule. */
export const supplierNames = (
  rows: RowResult<Record<string, unknown>>[],
): SupplierName[] =>
  rows.flatMap((r) => {
    if (r.kind === "blocked") return [];
    const name = cellText(r.data.supplierName);
    return name ? [{ name, taxId: cellText(r.data.supplierVat) }] : [];
  });

/**
 * The supplier a bill row names: the tax ID first, then the name. The import and
 * its preview both ask here; no contact is ever created.
 */
export function decideSupplier(
  index: ContactIndex,
  row: Record<string, unknown>,
) {
  const stated = cellText(row.supplierVat);
  const { orgCountry } = index;
  // A stated tax ID that cannot be read suggests nobody.
  if (stated && !canonicalTaxId(stated, null, orgCountry)) return null;
  const name = cellText(row.supplierName);
  const taxId = stated ? readTaxId(stated, null, orgCountry) : null;
  const match = findContact(index, name, taxId, "supplier");
  return match.kind === "none" ? null : { ...match, name: name || stated };
}
