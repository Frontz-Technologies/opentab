/**
 * The pure part of invoicing: what a form sends and the text key of a refusal,
 * safe in a client component. The index renders PDF files on the server, so a
 * browser bundle imports this instead.
 *
 * @example
 *   import { saleErrorKey, toSaleInput } from "@/lib/invoicing/client";
 */
export { purchaseErrorKey, saleErrorKey } from "./sale-error-key";
export { saleFormRefusal, toSaleInput, toQuoteInput } from "./sale-form-input";
export {
  billFormAmounts,
  otherTaxFigures,
  recordedTotal,
  statedTotalFits,
  toBillChanges,
  toBillInput,
} from "./bill-form-input";
export { toCreditInput, creditFormStart } from "./credit-form";
export type { CreditSource, CreditFormStart } from "./credit-form";
