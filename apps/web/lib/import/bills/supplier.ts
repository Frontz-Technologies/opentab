import { canonicalTaxId } from "@/lib/contacts";
import { cellText } from "../core/cell-text";
import { findContact, readTaxId, type ContactIndex } from "../sales/contacts";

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
  return match.kind === "found" ||
    match.kind === "ambiguous" ||
    match.kind === "taxIdDiffers"
    ? { ...match, name: name || stated }
    : null;
}
