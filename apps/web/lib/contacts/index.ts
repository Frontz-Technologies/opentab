/**
 * Contact tax identifiers, stored in `contact_identifier` rows: bare number
 * plus country.
 *
 * @example
 *   const rows = await selectContactsWithVat(db, orgCountry)
 *     .where(eq(contacts.orgId, orgId));
 *   const contacts = rows.map(withVatNumber);
 *   const ids = await contactIdsByTaxId(db, orgId, raw, orgCountry, country);
 */
import "server-only";

export {
  contactTaxFieldsOf,
  organisationCountry,
  VAT_SCHEME,
  selectContactsWithVat,
  withVatNumber,
} from "./tax-fields";
export type {
  ContactTaxFields,
  ContactWithTaxFields,
  ContactWithVat,
} from "./tax-fields";
export { listContacts, readContact, recentContacts } from "./read";
export {
  contactIdsByTaxId,
  lockedContactIdByTaxId,
  oldestSupplier,
} from "./find";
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
  taxIdText,
} from "./tax-id";
