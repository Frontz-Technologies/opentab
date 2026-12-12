import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { creditNotes, invoices, CREDIT_NOTE_STATUS } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { CREDIT_CHECK_CODE, type CreditCheckCode } from "@/lib/config";

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | Transaction;

export type CreditCheckResult =
  | { ok: true }
  | { ok: false; code: CreditCheckCode; remaining?: string };

type Refusal = Extract<CreditCheckResult, { ok: false }>;

/** Form-action error for a refused check: the code plus the room left. */
export function formRefusal({ code, remaining }: Refusal) {
  return {
    success: false as const,
    error: {
      _: [code] as string[],
      ...(remaining !== undefined && { remaining: [remaining] }),
    },
  };
}

/** Result of publish and send for a refused check. */
export function codeRefusal({ code, remaining }: Refusal) {
  return { success: false as const, error: code, remaining };
}

/** Statuses that count towards the cap. Drafts reserve nothing. */
const COUNTED = [CREDIT_NOTE_STATUS.PUBLISHED, CREDIT_NOTE_STATUS.SENT];

const toCents = (amount: string) => Math.round(Number(amount) * 100);
const fromCents = (cents: number) => (Math.max(cents, 0) / 100).toFixed(2);

export interface CreditCheckInput {
  orgId: string;
  invoiceId: string;
  contactId: string;
  currencyCode: string;
  newTotal: string;
  /** The credit note being published or sent: its own row must not count twice. */
  excludeCreditNoteId?: string;
}

/**
 * Checks that a credit note matches its invoice (client, currency) and that
 * the published and sent credit on the invoice plus this one stays within the
 * invoice total, in integer cents. Every query is scoped by `orgId`. An
 * invoice that is not in the org gives `CHANGED`. Callers that publish or send
 * lock the invoice row first (see `lockCreditNoteForTransition`).
 */
export async function checkCreditAgainstInvoice(
  exec: DbOrTx,
  input: CreditCheckInput,
): Promise<CreditCheckResult> {
  const { orgId, invoiceId } = input;
  const [invoice] = await exec
    .select({
      contactId: invoices.contactId,
      currencyCode: invoices.currencyCode,
      total: invoices.total,
    })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)));
  if (!invoice) return { ok: false, code: CREDIT_CHECK_CODE.CHANGED };
  if (invoice.contactId !== input.contactId) {
    return { ok: false, code: CREDIT_CHECK_CODE.CLIENT_MISMATCH };
  }
  if (invoice.currencyCode !== input.currencyCode) {
    return { ok: false, code: CREDIT_CHECK_CODE.CURRENCY_MISMATCH };
  }

  const [row] = await exec
    .select({
      cents: sql<string>`coalesce(sum(round(${creditNotes.total} * 100)), 0)::text`,
    })
    .from(creditNotes)
    .where(
      and(
        eq(creditNotes.orgId, orgId),
        eq(creditNotes.invoiceId, invoiceId),
        eq(creditNotes.currencyCode, invoice.currencyCode),
        inArray(creditNotes.status, COUNTED),
        input.excludeCreditNoteId
          ? ne(creditNotes.id, input.excludeCreditNoteId)
          : undefined,
      ),
    );
  const remaining = toCents(invoice.total) - Number(row?.cents ?? 0);
  if (toCents(input.newTotal) > remaining) {
    return {
      ok: false,
      code: CREDIT_CHECK_CODE.EXCEEDS_INVOICE,
      remaining: fromCents(remaining),
    };
  }
  return { ok: true };
}

/**
 * `checkCreditAgainstInvoice` for the form actions, as a form error.
 * Null when the check passes or there is no invoice.
 */
export async function creditFormRefusal(
  exec: DbOrTx,
  orgId: string,
  data: { invoiceId?: string; contactId: string; currencyCode: string },
  newTotal: string,
  excludeCreditNoteId?: string,
) {
  const { invoiceId, contactId, currencyCode } = data;
  if (!invoiceId) return null;
  const check = await checkCreditAgainstInvoice(exec, {
    orgId,
    invoiceId,
    contactId,
    currencyCode,
    newTotal,
    excludeCreditNoteId,
  });
  return check.ok ? null : formRefusal(check);
}

/**
 * Inside a transaction: lock the invoice row, then re-read the credit note
 * FOR UPDATE (lock order is always invoice, then credit note), confirm it is
 * still in one of `fromStatuses` and still points at `invoiceId`, and run the
 * check on the fresh row. A second tab waits on the invoice lock and then
 * sees the first one's credit.
 */
export async function lockCreditNoteForTransition(
  tx: Transaction,
  input: {
    orgId: string;
    creditNoteId: string;
    invoiceId: string | null;
    fromStatuses: number[];
  },
): Promise<CreditCheckResult> {
  const { orgId, creditNoteId, invoiceId } = input;
  if (invoiceId) {
    await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)))
      .for("update");
  }
  const [cn] = await tx
    .select({
      status: creditNotes.status,
      invoiceId: creditNotes.invoiceId,
      contactId: creditNotes.contactId,
      currencyCode: creditNotes.currencyCode,
      total: creditNotes.total,
    })
    .from(creditNotes)
    .where(and(eq(creditNotes.id, creditNoteId), eq(creditNotes.orgId, orgId)))
    .for("update");
  if (
    !cn ||
    !input.fromStatuses.includes(cn.status) ||
    cn.invoiceId !== invoiceId
  ) {
    return { ok: false, code: CREDIT_CHECK_CODE.CHANGED };
  }
  if (!invoiceId) return { ok: true };
  return checkCreditAgainstInvoice(tx, {
    orgId,
    invoiceId,
    contactId: cn.contactId,
    currencyCode: cn.currencyCode,
    newTotal: cn.total,
    excludeCreditNoteId: creditNoteId,
  });
}
