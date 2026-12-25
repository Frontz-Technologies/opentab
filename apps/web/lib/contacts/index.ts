/**
 * How a tax ID is read: the bare number with its country, and the text people
 * write (the number with its EU prefix).
 *
 * @example
 *   canonicalTaxId("DE 811111111", null, "GR"); // { number: "811111111", country: "DE" }
 *   taxIdDisplay("811111111", "DE"); // "DE811111111"
 */
export {
  canonicalTaxId,
  isoCountry,
  LOOK_ALIKE_GREEK,
  LOOK_ALIKE_LATIN,
  readableTaxText,
  TAX_ID_GREEK_PREFIX,
  TAX_ID_LABEL,
  TAX_ID_SEPARATORS,
  taxIdDisplay,
  taxIdText,
} from "./tax-id";
