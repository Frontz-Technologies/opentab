"use server";

import { saleRefusal } from "../invoices/sale-refusal";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { contextForWeb, execute, runAction } from "@/lib/capabilities";
import {
  billCheckSchema,
  billFormSchema,
  saleFormFigures,
  type BillFormValues,
} from "@/lib/entities";
import {
  purchaseErrorKey,
  saleFormRefusal,
  statedTotalFits,
  toBillChanges,
  toBillInput,
} from "@/lib/invoicing/client";
import { authorizeSession } from "@/lib/permissions";
import type { BillMatch } from "./new/expense-match-panel";

export interface BookedBill {
  own?: boolean;
  number?: string | null;
  date?: string;
  total?: string;
  currency?: string;
}

/** What the expense form gets back: the saved document, or the key of the text to show. */
export type BillSaveResult =
  | {
      ok: true;
      id: string;
      firstContentKept?: true;
      /** The contact now owed, where a supplier was named. */
      supplier?: string;
    }
  | {
      ok: false;
      key: string;
      amount?: string;
      /** The closed period of a refusal, as the user writes dates. */
      start?: string;
      end?: string;
      line?: number;
      field?: string;
      documentId?: string;
      code?: string;
      /** Why a record cannot be booked, with the key "refused". */
      reason?: string;
      /** The expense that has an inbox file's purchase; `own`: the file's item. */
      booked?: BookedBill;
      /** The user has this expense already; nothing was saved. */
      match?: BillMatch;
    };

const editSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(["bill", "supplier_credit"]),
  version: z.string().regex(/^\d{1,16}$/),
  /** The values the form opened with: only what differs from them is sent. */
  opened: z.unknown(),
});

const refused = (key: string): BillSaveResult => ({
  ok: false,
  key,
  ...(key === "noPermission" && { code: "forbidden" }),
});

function read(
  raw: unknown,
): { values: BillFormValues } | { refusal: BillSaveResult } {
  const parsed = billFormSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      refusal: { ok: false, ...saleFormRefusal(parsed.error.issues) },
    };
  }
  // The total on the paper is only checked here: the capabilities never see it.
  if (!statedTotalFits(parsed.data)) {
    return {
      refusal: { ok: false, key: "statedTotal", field: "totalAsPrinted" },
    };
  }
  return { values: parsed.data };
}

function refresh(id: string) {
  revalidatePath("/expenses");
  revalidatePath(`/expenses/${id}`);
  revalidatePath("/inbox");
}

/** True when a new expense with a receipt would book nothing: an unread total is never 0.00. */
function booksNothing(form: BillFormValues): boolean {
  if (!form.fileId || form.amountsMode === "recorded") return false;
  const { totals } = saleFormFigures(
    form.lines.map((l, sortOrder) => ({ ...l, sortOrder, description: "" })),
    form.pricesIncludeTax,
    form.currencyCode,
  );
  return Number(totals.total) === 0;
}

/**
 * The answer for an expense or supplier credit the user may have already: the
 * panel, and nothing is saved. Null when there is none.
 */
async function alreadyHad(
  form: BillFormValues,
  kind: "bill" | "supplier_credit",
): Promise<BillSaveResult | null> {
  const { attemptId, contactId, supplierName, supplierTaxId, number } = form;
  const { issueDate, currencyCode, pricesIncludeTax } = form;
  const check = billCheckSchema.parse({
    ...{ kind, attemptId, contactId, supplierName, supplierTaxId, number },
    ...{ issueDate, currencyCode, pricesIncludeTax },
    lines: form.lines.map(({ quantity, unitPrice, taxRate }) => ({
      quantity,
      unitPrice,
      taxRate,
    })),
  });
  const found = await runAction("check_bill_match", check);
  const match = found.ok ? found.data.match : null;
  return match ? { ok: false, key: "alreadyRecorded", match } : null;
}

/**
 * A new bill; a repeat of the same open form answers with the first one and says
 * its content was kept. An expense the user may have already is answered with
 * the panel instead, unless they chose to save it as a new one (`separate`).
 */
export async function createBillAction(
  raw: unknown,
  options?: { separate?: boolean },
): Promise<BillSaveResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const form = read(raw);
  if ("refusal" in form) return form.refusal;
  if (booksNothing(form.values)) return { ok: false, key: "zeroTotal" };
  if (options?.separate !== true) {
    const had = await alreadyHad(form.values, "bill");
    if (had) return had;
  }
  const input = toBillInput(form.values, session.org.defaultCurrency);
  const made = await execute("create_bill", input, await contextForWeb());
  if (!made.ok)
    return { ok: false, ...(await saleRefusal(made.error, purchaseErrorKey)) };
  const { id } = made.data;
  const replayed = "replayed" in made.data && made.data.replayed === true;
  refresh(id);
  return { ok: true, id, ...(replayed && { firstContentKept: true as const }) };
}

/**
 * A new supplier credit, lowering the chosen bill when one is chosen. One the
 * user may have already is answered with the panel, as for a bill.
 */
export async function createSupplierCreditAction(
  raw: unknown,
  billId: string | null,
  options?: { separate?: boolean },
): Promise<BillSaveResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const form = read(raw);
  if ("refusal" in form) return form.refusal;
  const bill = z.uuid().nullable().safeParse(billId);
  if (!bill.success) return refused("generic");
  if (options?.separate !== true) {
    const had = await alreadyHad(form.values, "supplier_credit");
    if (had) return had;
  }
  // A credit takes no payment, and its amounts are computed.
  const {
    paidOn: _paid,
    amountsMode: _mode,
    ...input
  } = toBillInput(form.values, session.org.defaultCurrency);
  const made = await execute(
    "create_supplier_credit",
    { ...input, ...(bill.data && { credits: [{ documentId: bill.data }] }) },
    await contextForWeb(),
  );
  if (!made.ok)
    return { ok: false, ...(await saleRefusal(made.error, purchaseErrorKey)) };
  const { id } = made.data;
  refresh(id);
  if (bill.data) refresh(bill.data);
  const replayed = "replayed" in made.data && made.data.replayed === true;
  return { ok: true, id, ...(replayed && { firstContentKept: true as const }) };
}

/** An edit of a bill or a supplier credit: only the changed fields are sent. */
export async function updateBillAction(
  raw: unknown,
  rawEdit: unknown,
): Promise<BillSaveResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const edit = editSchema.safeParse(rawEdit);
  if (!edit.success) return refused("generic");
  const opened = billFormSchema.safeParse(edit.data.opened);
  if (!opened.success) return refused("generic");
  const form = read(raw);
  if ("refusal" in form) return form.refusal;
  const { id, kind, version } = edit.data;
  const changes = toBillChanges(
    form.values,
    opened.data,
    session.org.defaultCurrency,
  );
  if (!changes) return { ok: true, id };
  const saved = await execute(
    `update_${kind}`,
    { ...changes, id, version },
    await contextForWeb(),
  );
  if (!saved.ok)
    return { ok: false, ...(await saleRefusal(saved.error, purchaseErrorKey)) };
  refresh(id);
  return { ok: true, id };
}

/**
 * The bill typed for a file waiting in the inbox: books it, links the file and
 * takes the item off. A bill that has the purchase already is named instead,
 * unless the person chose to save this one as well (`isNew`).
 */
export async function createInboxBillAction(
  raw: unknown,
  inboxItemId: string,
  /** `credit`: the file is a credit note, saved as a supplier credit. */
  options?: { isNew?: boolean; credit?: { billId?: string } },
): Promise<BillSaveResult> {
  const session = await authorizeSession("books.write");
  if (!session) return refused("noPermission");
  const form = read(raw);
  if ("refusal" in form) return form.refusal;
  const item = z.uuid().safeParse(inboxItemId);
  const lowered = z.uuid().optional().safeParse(options?.credit?.billId);
  if (!item.success || !lowered.success) return refused("generic");
  const { totals } = saleFormFigures(
    form.values.lines.map((l, sortOrder) => ({
      ...l,
      sortOrder,
      description: "",
    })),
    form.values.pricesIncludeTax,
    form.values.currencyCode,
    "bill",
  );
  if (!(Number(totals.total) > 0)) return { ok: false, key: "inboxZeroTotal" };
  const bill = toBillInput(form.values, session.org.defaultCurrency);
  const { fileId: _file, paidOn: _paid, amountsMode: _mode, ...credit } = bill;
  const made = await execute(
    "create_bill_from_inbox",
    {
      inboxItemId: item.data,
      ...(options?.credit
        ? {
            supplierCredit: {
              ...credit,
              ...(lowered.data && {
                credits: [{ documentId: lowered.data }],
              }),
            },
          }
        : { bill }),
      isNew: options?.isNew,
    },
    await contextForWeb(),
  );
  if (!made.ok)
    return { ok: false, ...(await saleRefusal(made.error, purchaseErrorKey)) };
  return inboxAnswer(made.data);
}

const INBOX_REFUSAL: Record<string, string> = {
  busy: "inboxBusy",
  changed: "changedElsewhere",
  file_gone: "inboxFileGone",
  credit_note: "inboxCreditNote",
};

/** What a write on an inbox item answered, as the form and the cards read it. */
function inboxAnswer(out: {
  kind: string;
  id?: string;
  own?: boolean;
  supplier?: string;
  reason?: string;
  bill?: Omit<BookedBill, "own">;
}): BillSaveResult {
  if (out.kind === "saved" && out.id) {
    refresh(out.id);
    return { ok: true, id: out.id, supplier: out.supplier };
  }
  if (out.kind === "refused") {
    return { ok: false, key: "refused", reason: out.reason };
  }
  if (out.kind === "booked") {
    return {
      ok: false,
      key: "inboxBooked",
      documentId: out.id,
      booked: { ...out.bill, own: out.own },
    };
  }
  return {
    ok: false,
    key: INBOX_REFUSAL[out.kind] ?? "inboxGone",
  };
}

export async function createBill(input: unknown) {
  return runAction("create_bill", input);
}
export async function createSupplierCredit(input: unknown) {
  return runAction("create_supplier_credit", input);
}
export async function updateSupplierCredit(input: unknown) {
  return runAction("update_supplier_credit", input);
}
export async function createBillFromInbox(input: unknown) {
  return runAction("create_bill_from_inbox", input);
}
export async function linkInboxFile(input: unknown) {
  return runAction("link_inbox_file", input);
}
export async function voidBill(input: unknown) {
  return runAction("void_bill", input);
}
export async function voidSupplierCredit(input: unknown) {
  return runAction("void_supplier_credit", input);
}
export async function updateBill(input: unknown) {
  return runAction("update_bill", input);
}
/** The dialog sends the same key for the same attempt: one payment per key. */
export async function recordBillPayment(
  input: unknown,
  idempotencyKey: string,
) {
  return runAction("record_payment_bill", input, { idempotencyKey });
}
export async function nameRecordSupplier(input: unknown) {
  return runAction("name_record_supplier", input);
}
export async function checkBillMatch(input: unknown) {
  return runAction("check_bill_match", input);
}
