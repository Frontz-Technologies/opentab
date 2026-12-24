/**
 * How a tax ID is read: the bare number with its country, and the text people
 * write (the number with its EU prefix).
 *
 * @example
 *   canonicalTaxId("DE 811111111", null, "GR"); // { number: "811111111", country: "DE" }
 *   taxIdDisplay("811111111", "DE"); // "DE811111111"
 */
export { canonicalTaxId, taxIdDisplay, taxIdText } from "./tax-id";
