"use server";

import { saleRefusal } from "../invoices/sale-refusal";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  contextForWeb,
  execute,
  type CapabilityErrorDto,
} from "@/lib/capabilities";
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
import { findBillMatch } from "./bill-match";
import type { MatchView } from "./match-view";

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
      /** Why a record cannot be booked. */
      reason?: string;
      /** The expense that has an inbox file's purchase; `own`: the file's item. */
      booked?: BookedBill;
      /** The user has this expense already; nothing was saved. */
      match?: MatchView;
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
  session: Parameters<typeof findBillMatch>[0],
  form: BillFormValues,
  kind: "bill" | "supplier_credit",
): Promise<BillSaveResult | null> {
  const check = billCheckSchema.parse({ ...form, kind, receiptFields: [] });
  const match = await findBillMatch(session, check);
  return match ? { ok: false, key: "alreadyRecorded", match } : null;
}

/**
 * Before a receipt just read fills the form: the panel for an expense the user
 * has already, or null. Also null when the check fails: the save checks again.
 */
export async function checkBillMatch(
  raw: unknown,
): Promise<MatchView | null | { code: "forbidden" }> {
  const session = await authorizeSession("books.write");
  if (!session) return { code: "forbidden" };
  const parsed = billCheckSchema.safeParse(raw);
  return parsed.success ? findBillMatch(session, parsed.data) : null;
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
    const had = await alreadyHad(session, form.values, "bill");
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
    const had = await alreadyHad(session, form.values, "supplier_credit");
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

const paymentSchema = z.strictObject({
  id: z.uuid(),
  attemptKey: z.string().regex(/^[A-Za-z0-9._:-]{1,255}$/),
  paidOn: z.iso.date(),
  amount: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  exchangeRate: z
    .string()
    .regex(/^\d{1,6}(\.\d{1,8})?$/)
    .optional(),
});

/** One call for a button of the expense page, then the list and the page are read again. */
async function act(
  name: Parameters<typeof execute>[0],
  input: unknown,
  documentId: string,
  attemptKey?: string,
): Promise<BillSaveResult> {
  const ctx = await contextForWeb();
  const result = await execute(
    name,
    input,
    attemptKey ? { ...ctx, idempotencyKey: attemptKey } : ctx,
  );
  if (!result.ok)
    return {
      ok: false,
      ...(await saleRefusal(result.error, purchaseErrorKey)),
    };
  refresh(documentId);
  revalidatePath("/dashboard");
  revalidatePath("/reports");
  return { ok: true, id: documentId };
}

/** The first checked input of a button, for a role that may change expenses. */
async function checked<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  run: (input: T) => Promise<BillSaveResult>,
): Promise<BillSaveResult> {
  if (!(await authorizeSession("books.write"))) return refused("noPermission");
  const parsed = schema.safeParse(raw);
  return parsed.success ? run(parsed.data) : refused("generic");
}

/** One payment per `attemptKey`: the dialog sends the same key for the same attempt. */
export async function recordBillPayment(raw: unknown) {
  return checked(paymentSchema, raw, ({ attemptKey, ...input }) =>
    act("record_payment_bill", input, input.id, attemptKey),
  );
}

export async function voidBillPayment(raw: unknown) {
  const schema = z.strictObject({ id: z.uuid(), documentId: z.uuid() });
  return checked(schema, raw, ({ id, documentId }) =>
    act("void_payment", { id }, documentId),
  );
}

/**
 * "Delete" of the expense page: the document is voided and stays readable.
 * `withPayment`: its one whole payment is voided with it.
 */
export async function deleteExpenseDocument(raw: unknown) {
  const schema = z.strictObject({
    id: z.uuid(),
    kind: z.enum(["bill", "supplier_credit"]),
    withPayment: z.boolean(),
  });
  return checked(schema, raw, ({ id, kind, withPayment }) =>
    kind === "bill"
      ? act("void_bill", { id, withPayment }, id)
      : act("void_supplier_credit", { id }, id),
  );
}

/** "Paid on <date>?" answered yes: one payment of what is open, typed by the person. */
export async function payBillOnDate(raw: unknown) {
  const schema = z.strictObject({
    id: z.uuid(),
    version: z.string().regex(/^\d{1,16}$/),
    paidOn: z.iso.date(),
  });
  return checked(schema, raw, (input) => act("update_bill", input, input.id));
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
  if (!made.ok) return inboxRefused(made.error);
  return inboxAnswer(made.data);
}

const INBOX_REFUSAL: Record<string, string> = {
  busy: "inboxBusy",
  changed: "changedElsewhere",
  file_gone: "inboxFileGone",
  credit_note: "inboxCreditNote",
};

/** A refused write on an inbox item, with its reason word for the screen. */
async function inboxRefused(error: CapabilityErrorDto) {
  if (error.code === "not_found") return refused("inboxGone");
  const reason = error.issues?.find((i) => i.path === "reason")?.message;
  const key = reason && INBOX_REFUSAL[reason];
  if (key) return refused(key);
  return {
    ok: false as const,
    ...(await saleRefusal(error, purchaseErrorKey)),
    reason,
  };
}

/** What a write on an inbox item answered, as the form and the cards read it. */
function inboxAnswer(out: {
  kind: string;
  id?: string;
  own?: boolean;
  supplier?: string;
  bill?: Omit<BookedBill, "own">;
}): BillSaveResult {
  if (out.kind === "saved" && out.id) {
    refresh(out.id);
    return { ok: true, id: out.id, supplier: out.supplier };
  }
  if (out.kind === "booked") {
    return {
      ok: false,
      key: "inboxBooked",
      documentId: out.id,
      booked: { ...out.bill, own: out.own },
    };
  }
  return refused(INBOX_REFUSAL[out.kind]!);
}

/** "Add my file to it": the inbox file goes to the bill that has the purchase. */
export async function linkInboxFileAction(
  raw: unknown,
): Promise<BillSaveResult> {
  const schema = z.strictObject({
    inboxItemId: z.uuid(),
    billId: z.uuid(),
  });
  return checked(schema, raw, async (input) => {
    const out = await execute("link_inbox_file", input, await contextForWeb());
    if (!out.ok) return inboxRefused(out.error);
    return inboxAnswer(out.data);
  });
}

/** "Name the supplier" on a record that names nobody to owe. */
export async function nameRecordSupplierAction(
  raw: unknown,
): Promise<BillSaveResult> {
  if (!(await authorizeSession("books.write"))) return refused("noPermission");
  const out = await execute("name_record_supplier", raw, await contextForWeb());
  if (!out.ok) {
    const unreadable = out.error.issues?.some(
      (i) => i.message === "unreadable_tax_id",
    );
    if (unreadable) return { ok: false, key: "unreadableTaxId" };
    return inboxRefused(out.error);
  }
  return inboxAnswer(out.data);
}
