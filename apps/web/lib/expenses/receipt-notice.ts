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
}

const cents = (amount: string) => Math.round(Number(amount) * 100);

/**
 * What the form says that the printed document does not: its total is more
 * than 2 cents off, or its VAT is off by more than 2 cents plus half a cent a
 * line. Null when the form agrees. A line without a rate has no VAT yet, so
 * with prices before VAT its total is not compared, and the VAT only when
 * every line has a rate.
 */
export function receiptNoticeOf(
  input: ReceiptNoticeInput,
): ReceiptNotice | null {
  const { items, usesInclusiveTax, totalAmount, vatAmount } = input;
  if (items.length === 0) return null;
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

  const total =
    printedTotal !== "" &&
    (rated || usesInclusiveTax) &&
    Math.abs(cents(form.total) - cents(printedTotal)) > 2
      ? { form: form.total, printed: Number(printedTotal).toFixed(2) }
      : null;
  const vat =
    printedVat !== "" &&
    rated &&
    Math.abs(cents(form.taxAmount) - cents(printedVat)) > 2 + items.length / 2
      ? { form: form.taxAmount, printed: Number(printedVat).toFixed(2) }
      : null;
  const totalRefused =
    printedTotal === "" && totalAmount?.trim() ? totalAmount.trim() : null;

  return total || vat || totalRefused ? { total, vat, totalRefused } : null;
}
