import type { SavedDocument } from "@/components/documents/use-document-submit";
import type { FormError } from "@/components/forms/use-refusal";
import { billFormSchema, type BillFormValues } from "@/lib/entities";
import {
  saleFormRefusal,
  statedTotalFits,
  toBillChanges,
  toBillInput,
} from "@/lib/invoicing/client";
import {
  checkBillMatch,
  createBill,
  createBillFromInbox,
  createSupplierCredit,
  updateBill,
  updateSupplierCredit,
} from "../bill-actions";
import type { BillMatch } from "./expense-match-panel";

/** The bill that has the purchase of an inbox file; `own`: the file's item. */
export interface BookedBill {
  own?: boolean;
  number?: string | null;
  date?: string;
  total?: string;
  currency?: string;
}

/** What a save answers; an inbox file's booking also names its `kind`. */
export type BillSaved =
  SavedDocument | Awaited<ReturnType<typeof createBillFromInbox>>;

export interface BillTarget {
  baseCurrency: string;
  edit?: {
    id: string;
    kind: "bill" | "supplier_credit";
    version: string;
    /** The values the form opened with: only what differs from them is sent. */
    opened: unknown;
  };
  /** A new supplier credit: the bill it lowers, or none. */
  credit?: { billId?: string };
  inboxId?: string;
}

export interface BillRead {
  form: BillFormValues;
  opened?: BillFormValues;
}

/** The form's values checked, or what stops the save before any call. */
export function readBill(
  values: unknown,
  { edit }: BillTarget,
): BillRead | { stop: FormError } {
  const opened = edit && billFormSchema.safeParse(edit.opened);
  if (opened && !opened.success) return { stop: { key: "generic" } };
  const parsed = billFormSchema.safeParse(values);
  if (!parsed.success) {
    return { stop: saleFormRefusal(parsed.error.issues) };
  }
  // The total on the paper is only checked here: the capabilities never see it.
  if (!statedTotalFits(parsed.data)) {
    return { stop: { key: "statedTotal", field: "totalAsPrinted" } };
  }
  return { form: parsed.data, opened: opened?.data };
}

/** The documents a new bill or supplier credit may already be, or null. */
export async function findMatch(
  form: BillFormValues,
  kind: "bill" | "supplier_credit",
): Promise<BillMatch | null> {
  const { attemptId, contactId, supplierName, supplierTaxId, number } = form;
  const { issueDate, currencyCode, pricesIncludeTax } = form;
  const found = await checkBillMatch({
    ...{ kind, attemptId, contactId, supplierName, supplierTaxId, number },
    ...{ issueDate, currencyCode, pricesIncludeTax },
    lines: form.lines.map(({ quantity, unitPrice, taxRate }) => ({
      quantity,
      unitPrice,
      taxRate,
    })),
  });
  // A failed check does not stop the save, which is refused for the same cause.
  return found.ok ? found.data.match : null;
}

/** A credit takes no payment, its amounts are computed, and it may lower a bill. */
function creditInput(
  form: BillFormValues,
  baseCurrency: string,
  billId: string | undefined,
) {
  const {
    paidOn: _paid,
    amountsMode: _mode,
    ...input
  } = toBillInput(form, baseCurrency);
  return { ...input, ...(billId && { credits: [{ documentId: billId }] }) };
}

/** The bill or supplier credit typed for a file waiting in the inbox. */
function bookFromInbox(
  form: BillFormValues,
  { baseCurrency, credit, inboxId }: BillTarget,
  isNew: boolean,
) {
  const booking = { inboxItemId: inboxId, isNew };
  if (!credit) {
    const bill = toBillInput(form, baseCurrency);
    return createBillFromInbox({ ...booking, bill });
  }
  // The item's file goes with it: the form sends none.
  const { fileId: _file, ...supplierCredit } = creditInput(
    form,
    baseCurrency,
    credit.billId,
  );
  return createBillFromInbox({ ...booking, supplierCredit });
}

/**
 * Saves, edits or books the read form as the target says. `isNew`: the user saw
 * the bill that has an inbox file's purchase and books this one anyway.
 */
export async function sendBill(
  { form, opened }: BillRead,
  target: BillTarget,
  isNew: boolean,
): Promise<BillSaved> {
  const { edit, inboxId, credit, baseCurrency } = target;
  if (edit && opened) {
    const changes = toBillChanges(form, opened, baseCurrency);
    if (!changes) return { ok: true, data: { id: edit.id } };
    const input = { ...changes, id: edit.id, version: edit.version };
    return edit.kind === "bill"
      ? updateBill(input)
      : updateSupplierCredit(input);
  }
  if (inboxId) return bookFromInbox(form, target, isNew);
  return credit
    ? createSupplierCredit(creditInput(form, baseCurrency, credit.billId))
    : createBill(toBillInput(form, baseCurrency));
}
