import { buildAutofilledLineItems } from "@/lib/expenses/autofill-line-items";
import { acceptExtractionPreview } from "@/lib/expenses/extraction-preview-state";
import { decidePriceBasis } from "@/lib/expenses/price-basis";
import { checkBillMatch } from "../bill-actions";
import type { UploadedReceipt } from "../upload-actions";
import { identityOfFields, type BillFields } from "./form-values";

/** The fields the person set themselves; a read leaves those alone. */
export interface Touched {
  date: boolean;
  currency: boolean;
  inclusive: boolean;
}

/** What the read document printed, while lines of that read are in the form. */
export interface Printed {
  totalAmount: string | null;
  vatAmount: string | null;
  currency: string | null;
  linesRead: boolean;
  /** The lines of this read whose rate the document did not show. */
  unratedIds: Set<string>;
  refusedDismissed: boolean;
}

type ReceiptField = "number" | "date" | "currency" | "party" | "amount" | "vat";
export type Plan = NonNullable<ReturnType<typeof planAutofill>>;

/** The form as filling in the receipt would leave it; nothing is changed. */
export function planAutofill(
  result: UploadedReceipt,
  cur: BillFields,
  touched: Touched,
  baseCurrency: string,
) {
  const data = result.extractedData;
  if (!data) return null;
  // The read decides the switch only while it fills the lines and the user has
  // not set it; "unclear" leaves it as it is.
  const fills =
    cur.items.length === 0 && (data.lineItems.length > 0 || data.totalAmount);
  const basis =
    fills && !touched.inclusive
      ? decidePriceBasis({
          lines: data.lineItems,
          totalAmount: data.totalAmount,
          netAmount: data.netAmount,
          vatAmount: data.vatAmount,
        })
      : "unclear";
  const inclusive =
    basis === "unclear" ? cur.usesInclusiveTax : basis === "inclusive";
  // An unread total makes no line: the form stays empty, never 0.00.
  const builtItems = fills
    ? buildAutofilledLineItems({
        lineItems: data.lineItems,
        totalAmount: data.totalAmount,
        description: data.description,
        usesInclusiveTax: inclusive,
        currency: data.currency ?? cur.currencyCode,
      })
    : [];
  return acceptExtractionPreview({
    state: cur,
    defaultCurrency: baseCurrency,
    usesInclusiveTax: inclusive,
    supplierMatch: result.supplierMatch,
    data,
    builtItems,
    userSet: { date: touched.date, currency: touched.currency },
  });
}

/** The differences whose value the receipt gave, not the user. */
function receiptFieldsOf(plan: Plan): ReceiptField[] {
  const filled = plan.previewFields;
  const lines = plan.previewLineItems.size > 0;
  const party =
    filled.has("supplierName") ||
    filled.has("supplierVat") ||
    filled.has("contactId");
  return [
    filled.has("supplierInvoiceNumber") && "number",
    filled.has("expenseDate") && "date",
    filled.has("currencyCode") && "currency",
    party && "party",
    lines && "amount",
    lines && "vat",
  ].filter(Boolean) as ReceiptField[];
}

export const readSomething = (data: UploadedReceipt["extractedData"]) =>
  !!data &&
  !!(
    data.vendorName ||
    data.totalAmount ||
    data.date ||
    data.categoryId ||
    data.lineItems.length > 0
  );

/** The panel for an expense the form would match once the receipt is in it. */
export async function matchOf(
  result: UploadedReceipt,
  cur: BillFields,
  touched: Touched,
  context: { attemptId: string; baseCurrency: string },
) {
  const plan = planAutofill(result, cur, touched, context.baseCurrency);
  if (!plan) return null;
  const next = { ...cur, ...plan.nextState };
  try {
    const found = await checkBillMatch({
      kind: "bill",
      attemptId: context.attemptId,
      contactId: next.contactId || null,
      supplierName: next.supplierName,
      supplierTaxId: next.supplierVat,
      number: next.supplierInvoiceNumber,
      issueDate: next.expenseDate,
      currencyCode: next.currencyCode,
      pricesIncludeTax: next.usesInclusiveTax,
      lines: next.items.map(({ quantity, unitPrice, taxRate }) => ({
        quantity,
        unitPrice,
        taxRate,
      })),
    });
    return found.ok && found.data.match
      ? {
          match: found.data.match,
          fromReceipt: receiptFieldsOf(plan),
          form: identityOfFields(next),
        }
      : null;
  } catch {
    // The save checks again.
    return null;
  }
}
