/**
 * Contact tax identifiers (VAT number, tax office, registry number), stored in
 * `contact_identifier` rows: the bare number plus its country.
 *
 * @example
 *   const rows = await selectContactsWithVat(db).where(eq(contacts.orgId, orgId));
 *   const contacts = rows.map(withVatNumber);
 *   const ids = await contactIdsByTaxId(db, orgId, raw, orgCountry, country);
 */
export {
  contactTaxFieldsOf,
  organisationCountry,
  VAT_SCHEME,
  selectContactsWithVat,
  withVatNumber,
  withVatNumbers,
} from "./tax-fields";
export type {
  ContactTaxFields,
  ContactWithTaxFields,
  ContactWithVat,
} from "./tax-fields";
export { contactIdsByTaxId, lockedContactIdByTaxId } from "./find";
export { sourceContactId } from "./source-contact";
export type { SourceParty } from "./source-contact";
export {
  addContactTaxFields,
  addImportedTaxFields,
  saveTaxFields,
  taxIdentifierRows,
} from "./save";
export type { TaxFields } from "./save";
export {
  canonicalTaxId,
  isoCountry,
  LOOK_ALIKE_GREEK,
  LOOK_ALIKE_LATIN,
  readableTaxText,
  TAX_ID_GREEK_PREFIX,
  TAX_ID_LABEL,
  TAX_ID_MAX_LENGTH,
  TAX_ID_SEPARATORS,
  taxIdDisplay,
  taxIdKey,
  taxIdText,
} from "./tax-id";
