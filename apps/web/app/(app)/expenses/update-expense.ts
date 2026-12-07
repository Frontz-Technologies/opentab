import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  expenses,
  expenseItems,
  expenseLineItemSchema,
  updateExpenseSchema,
} from "@/lib/entities";
import {
  calculateLineTotal,
  calculateInvoiceTotals,
} from "@/lib/invoicing/calculations";
import { getFxRateWithFallback } from "@/lib/fx";
import { isSupportedCurrency } from "@/lib/currency";
import { lockExpense, type ExpenseTx } from "@/lib/expenses";
import { isAmountEditBlocked } from "@/lib/documents";
import {
  assertContactInOrg,
  assertExpenseCategoryInOrg,
  CROSS_ORG_ACCESS_ERROR,
} from "@/lib/security";
import { createLogger } from "@/lib/logging";

const log = createLogger("expenses");

/**
 * Error codes of an expense save. The form turns each into translated text.
 * `changedElsewhere` comes with the current `version`.
 */
export type UpdateExpenseCode =
  | "notFound"
  | "referenceNotFound"
  | "amountLocked"
  | "itemsRequired"
  | "rateUnavailable"
  | "changedElsewhere"
  | "saveFailed";

export type UpdateExpenseResult =
  | { success: true }
  | { success: false; error: Record<string, string[]>; version?: string };

const fail = (code: UpdateExpenseCode, version?: string) => ({
  success: false as const,
  error: { _: [code] },
  ...(version ? { version } : {}),
});

/**
 * The token the form sends back to say which saved state it was loaded from.
 * It is the `updated_at` of the expense in milliseconds.
 */
export function expenseVersion(row: { updatedAt: Date }): string {
  return String(row.updatedAt.getTime());
}

/**
 * Exchange rate for the expense after a save. The saved rate stays unless the
 * currency or the date changed, so reports of past months do not move on an
 * unrelated edit. Returns null when a new rate is needed and cannot be had.
 */
async function nextRate(
  existing: { currencyCode: string; expenseDate: string; exchangeRate: string },
  next: { currencyCode: string; expenseDate: string },
  orgCurrency: string,
): Promise<string | null> {
  const changed =
    next.currencyCode !== existing.currencyCode.toUpperCase() ||
    next.expenseDate !== existing.expenseDate;
  if (!changed) return existing.exchangeRate;
  if (next.currencyCode === orgCurrency.toUpperCase()) return "1.000000";
  if (
    !isSupportedCurrency(next.currencyCode) ||
    !isSupportedCurrency(orgCurrency)
  ) {
    return null;
  }
  try {
    const fx = await getFxRateWithFallback(
      new Date(`${next.expenseDate}T00:00:00Z`),
      next.currencyCode,
      orgCurrency,
    );
    return fx.rate.toFixed(6);
  } catch {
    return null;
  }
}

/**
 * The form without the "at least one line" rule: a save without lines is only
 * valid when the stored expense has none either. That is checked against the
 * stored row inside the transaction, never from anything the client sends.
 */
const updateFormSchema = updateExpenseSchema.extend({
  items: z.array(expenseLineItemSchema),
});

/** Reads and validates the form. Failures are ready to return. */
function parseForm(formData: FormData) {
  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return {
      ok: false as const,
      result: { success: false as const, error: { items: ["invalidItems"] } },
    };
  }

  const parsed = updateFormSchema.safeParse({
    contactId: formData.get("contactId") ?? "",
    categoryId: formData.get("categoryId") ?? "",
    expenseDate: formData.get("expenseDate"),
    paymentDate: formData.get("paymentDate") ?? "",
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    supplierInvoiceNumber: formData.get("supplierInvoiceNumber") ?? "",
    contactName: formData.get("contactName") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    description: formData.get("description") ?? "",
    notes: formData.get("notes") ?? "",
    items: rawItems,
  });
  if (!parsed.success) {
    return {
      ok: false as const,
      result: {
        success: false as const,
        error: parsed.error.flatten().fieldErrors,
      },
    };
  }
  return {
    ok: true as const,
    data: {
      ...parsed.data,
      currencyCode: parsed.data.currencyCode.toUpperCase(),
    },
  };
}

type Parsed = Extract<ReturnType<typeof parseForm>, { ok: true }>["data"];

/**
 * Writes the header and replaces all lines. Runs inside the locked
 * transaction. With `totals` null the saved amounts and tax mode stay as they
 * are, and no lines are written.
 */
async function writeExpense(
  tx: ExpenseTx,
  orgId: string,
  id: string,
  input: {
    data: Parsed;
    totals: ReturnType<typeof calculateInvoiceTotals> | null;
    exchangeRate: string;
    previousUpdatedAt: Date;
  },
) {
  const { data, totals, exchangeRate, previousUpdatedAt } = input;
  await tx
    .update(expenses)
    .set({
      contactId: data.contactId || null,
      categoryId: data.categoryId || null,
      expenseDate: data.expenseDate,
      paymentDate: data.paymentDate || null,
      currencyCode: data.currencyCode,
      exchangeRate,
      ...(totals && {
        usesInclusiveTax: data.usesInclusiveTax,
        subtotal: totals.subtotal,
        taxAmount: totals.taxAmount,
        total: totals.total,
      }),
      supplierInvoiceNumber: data.supplierInvoiceNumber || null,
      contactName: data.contactName || null,
      contactVatNumber: data.contactVatNumber || null,
      description: data.description || null,
      notes: data.notes || null,
      // Always moves forward, so the next version differs from this one.
      updatedAt: new Date(
        Math.max(Date.now(), previousUpdatedAt.getTime() + 1),
      ),
    })
    .where(and(eq(expenses.id, id), eq(expenses.orgId, orgId)));

  if (!totals) return;

  await tx.delete(expenseItems).where(eq(expenseItems.expenseId, id));
  await tx.insert(expenseItems).values(
    data.items.map((item, index) => {
      const line = calculateLineTotal({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        usesInclusiveTax: data.usesInclusiveTax,
      });
      return {
        expenseId: id,
        sortOrder: index,
        name: item.name,
        description: item.description || null,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        taxAmount: line.taxAmount,
        lineTotal: line.lineTotal,
      };
    }),
  );
}

async function hasItems(tx: ExpenseTx, id: string): Promise<boolean> {
  const [item] = await tx
    .select({ id: expenseItems.id })
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, id))
    .limit(1);
  return Boolean(item);
}

/**
 * Saves an edited expense in one transaction: header, then all lines. The
 * caller has checked the role. Nothing is saved unless everything is.
 *
 * Kept as they are: `expense_number`, `source`, `recurring_expense_id`,
 * `file_hash`, `import_idempotency_key` and the attachments.
 */
export async function runUpdateExpense(
  org: { id: string; defaultCurrency: string },
  id: string,
  formData: FormData,
): Promise<UpdateExpenseResult> {
  if (!z.string().uuid().safeParse(id).success) return fail("notFound");

  const form = parseForm(formData);
  if (!form.ok) return form.result;
  const { data } = form;
  const sentVersion = formData.get("version");

  const [existing] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.orgId, org.id)));
  if (!existing) return fail("notFound");

  // Contact and category are client input: they must belong to the org.
  try {
    if (data.contactId) await assertContactInOrg(db, data.contactId, org.id);
    if (data.categoryId) {
      await assertExpenseCategoryInOrg(db, data.categoryId, org.id);
    }
  } catch (err) {
    if (err instanceof Error && err.message === CROSS_ORG_ACCESS_ERROR) {
      return fail("referenceNotFound");
    }
    throw err;
  }

  // The rate lookup is a network call, so it runs before the transaction.
  const exchangeRate = await nextRate(existing, data, org.defaultCurrency);
  if (exchangeRate === null) return fail("rateUnavailable");

  // No lines sent: valid only when the stored expense has none (checked in the
  // transaction). The stored amounts then stay.
  const totals =
    data.items.length === 0
      ? null
      : calculateInvoiceTotals(
          data.items.map((i) => ({
            quantity: i.quantity,
            unitPrice: i.unitPrice,
            taxRate: i.taxRate,
          })),
          data.usesInclusiveTax,
        );

  try {
    return await db.transaction(async (tx): Promise<UpdateExpenseResult> => {
      const locked = await lockExpense(tx, org.id, id);
      if (!locked) return fail("notFound");

      // Another save, or a link to a source record, got in after the page
      // was loaded (or after the rate was looked up for the old values).
      const stale =
        (typeof sentVersion === "string" &&
          sentVersion !== expenseVersion(locked)) ||
        locked.currencyCode !== existing.currencyCode ||
        locked.expenseDate !== existing.expenseDate;
      if (stale) return fail("changedElsewhere", expenseVersion(locked));

      if (!totals && (await hasItems(tx, id))) return fail("itemsRequired");

      const next = {
        total: totals?.total ?? locked.total,
        currencyCode: data.currencyCode,
      };
      if (await isAmountEditBlocked(org.id, id, locked, next, tx)) {
        return fail("amountLocked");
      }

      await writeExpense(tx, org.id, id, {
        data,
        totals,
        exchangeRate,
        previousUpdatedAt: locked.updatedAt,
      });
      return { success: true };
    });
  } catch (err) {
    log.error("expense update failed", {
      orgId: org.id,
      expenseId: id,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return fail("saveFailed");
  }
}
