/**
 * Contact tax identifiers (VAT number, tax office, registry number).
 *
 * @example
 *   const rows = await db
 *     .select({ ...contactColumns })
 *     .from(contacts);
 *   const ids = await contactIdsByTaxId(db, orgId, normalizeTaxId(raw, cc), cc);
 */
export { contactColumns, contactTaxFields } from "./tax-fields";
export { contactIdsByTaxId } from "./find";
export {
  addContactTaxFields,
  addTaxFields,
  saveTaxFields,
  taxIdentifierRows,
} from "./save";
export type { TaxFields } from "./save";
