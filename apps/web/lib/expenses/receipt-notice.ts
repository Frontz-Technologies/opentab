import { calculateInvoiceTotals } from "@/lib/invoicing/calculations";
import { toAmount } from "@/lib/validation";

interface NoticeLine {
  quantity: string;
  unitPrice: string;
  /** "" while the document showed no rate. */
  taxRate: string;
}

export interface ReceiptNoticeInput {
  items: readonly NoticeLine[];
  usesInclusiveTax: boolean;
  /** The printed total and VAT as read, not yet parsed. */
  totalAmount: string | null;
  vatAmount: string | null;
  /** The lines came from this read, so a missing total is the read's, not the user's. */
  linesRead: boolean;
  /** The user closed the "not taken over" text: a total they typed is the form's. */
  refusedDismissed?: boolean;
}

interface Difference {
  form: string;
  printed: string;
}

export interface ReceiptNotice {
  total: Difference | null;
  vat: Difference | null;
  /** The printed total, when it was on the paper but is not a plain amount. */
  totalRefused: string | null;
  /** Lines were read but no total: there is nothing to compare the form with. */
  totalMissing: boolean;
}

const cents = (amount: string) => Math.round(Number(amount) * 100);

/** The form and printed amounts when they are more than `allowed` cents apart. */
function differenceOf(
  form: string,
  printed: string,
  allowed: number,
): Difference | null {
  return Math.abs(cents(form) - cents(printed)) > allowed
    ? { form, printed: Number(printed).toFixed(2) }
    : null;
}

/**
 * What the form says that the printed document does not: its total is more
 * than 2 cents off, or its VAT is off by more than 2 cents plus half a cent a
 * line. Null when the form agrees. A line without a rate has no VAT yet, so
 * with prices before VAT its total is not compared, and the VAT only when
 * every line has a rate. Without lines nothing is compared, but a printed
 * total that was not taken over is still said.
 */
export function receiptNoticeOf(
  input: ReceiptNoticeInput,
): ReceiptNotice | null {
  const { items, usesInclusiveTax, totalAmount, vatAmount } = input;
  const rated = items.every((i) => i.taxRate.trim() !== "");
  const form = calculateInvoiceTotals(
    items.map((i) => ({
      quantity: i.quantity || "0",
      unitPrice: i.unitPrice || "0",
      taxRate: i.taxRate || "0",
    })),
    usesInclusiveTax,
  );
  const printedTotal = toAmount(totalAmount);
  const printedVat = toAmount(vatAmount);

  const compare = items.length > 0;
  const total =
    compare && printedTotal !== "" && (rated || usesInclusiveTax)
      ? differenceOf(form.total, printedTotal, 2)
      : null;
  const vat =
    compare && printedVat !== "" && rated
      ? differenceOf(form.taxAmount, printedVat, 2 + items.length / 2)
      : null;
  const totalRefused =
    !input.refusedDismissed && printedTotal === "" && totalAmount?.trim()
      ? totalAmount.trim()
      : null;
  const totalMissing = input.linesRead && compare && !totalAmount?.trim();

  return total || vat || totalRefused || totalMissing
    ? { total, vat, totalRefused, totalMissing }
    : null;
}
