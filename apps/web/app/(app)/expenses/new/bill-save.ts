import type { CapabilityResult } from "@/lib/capabilities";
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
import { inboxRefusalKey } from "../inbox-answer";
import type { BillMatch } from "./expense-match-panel";

/** The bill that has the purchase of an inbox file; `own`: the file's item. */
export interface BookedBill {
  own?: boolean;
  number?: string | null;
  date?: string;
  total?: string;
  currency?: string;
}

/** A capability's answer, or a refusal the form words or shows by its key. */
export type BillAnswer =
  | CapabilityResult<{ id: string; status?: string; replayed?: boolean }>
  | {
      ok: false;
      key: string;
      field?: string;
      line?: number;
      documentId?: string;
      match?: BillMatch;
      booked?: BookedBill;
    };

export interface BillTarget {
  baseCurrency: string;
  /** The user chose "save as a new one". */
  separate: boolean;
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

async function editBill(
  form: BillFormValues,
  edit: NonNullable<BillTarget["edit"]>,
  baseCurrency: string,
): Promise<BillAnswer> {
  const opened = billFormSchema.safeParse(edit.opened);
  if (!opened.success) return { ok: false, key: "generic" };
  const changes = toBillChanges(form, opened.data, baseCurrency);
  if (!changes) return { ok: true, data: { id: edit.id } };
  const input = { ...changes, id: edit.id, version: edit.version };
  return edit.kind === "bill" ? updateBill(input) : updateSupplierCredit(input);
}

/** The bill or supplier credit typed for a file waiting in the inbox. */
async function inboxBill(
  form: BillFormValues,
  target: BillTarget,
): Promise<BillAnswer> {
  const { baseCurrency, credit } = target;
  let document;
  if (credit) {
    // The item's file goes with it: the form sends none.
    const { fileId: _file, ...input } = creditInput(
      form,
      baseCurrency,
      credit.billId,
    );
    document = { supplierCredit: input };
  } else {
    document = { bill: toBillInput(form, baseCurrency) };
  }
  const made = await createBillFromInbox({
    inboxItemId: target.inboxId,
    ...document,
    isNew: target.separate,
  });
  if (!made.ok) return made;
  const { kind, id, own, bill } = made.data;
  if (kind === "saved" && id) return { ok: true, data: { id } };
  if (kind === "refused") return { ok: false, key: "refused" };
  if (kind === "booked") {
    const booked = { ...bill, own };
    return { ok: false, key: "inboxBooked", documentId: id, booked };
  }
  return { ok: false, key: inboxRefusalKey(kind) };
}

/** The panel's answer for one the user may have already, else null. */
async function alreadyHad(
  form: BillFormValues,
  kind: "bill" | "supplier_credit",
): Promise<BillAnswer | null> {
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
  const match = found.ok ? found.data.match : null;
  return match ? { ok: false, key: "alreadyRecorded", match } : null;
}

/** Checks the form, then saves, edits or books it as the target says. */
export async function sendBill(
  values: unknown,
  target: BillTarget,
): Promise<BillAnswer> {
  const parsed = billFormSchema.safeParse(values);
  if (!parsed.success) {
    return { ok: false, ...saleFormRefusal(parsed.error.issues) };
  }
  const form = parsed.data;
  // The total on the paper is only checked here: the capabilities never see it.
  if (!statedTotalFits(form)) {
    return { ok: false, key: "statedTotal", field: "totalAsPrinted" };
  }
  const { edit, inboxId, credit, separate, baseCurrency } = target;
  if (edit) return editBill(form, edit, baseCurrency);
  if (inboxId) return inboxBill(form, target);
  if (!separate) {
    const had = await alreadyHad(form, credit ? "supplier_credit" : "bill");
    if (had) return had;
  }
  return credit
    ? createSupplierCredit(creditInput(form, baseCurrency, credit.billId))
    : createBill(toBillInput(form, baseCurrency));
}
