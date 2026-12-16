import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { expenses, expenseItems, updateExpenseSchema } from "@/lib/entities";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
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
import { keepsStoredAmounts, matchStoredLines } from "./stored-line-match";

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
 * Reads and validates the form. Failures are ready to return. An empty line
 * list passes here; the transaction accepts it only for an expense that has
 * no lines stored.
 */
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

  const parsed = updateExpenseSchema.safeParse({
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
 * Writes the header and, when `amounts` is set, replaces all lines. Without
 * `amounts` the saved amounts, tax mode and lines stay as they are. Runs inside
 * the locked transaction.
 */
async function writeExpense(
  tx: ExpenseTx,
  orgId: string,
  id: string,
  input: {
    data: Parsed;
    amounts: ReturnType<typeof resolveAmounts> | null;
    exchangeRate: string;
    previousUpdatedAt: Date;
  },
) {
  const { data, amounts, exchangeRate, previousUpdatedAt } = input;
  const totals = amounts?.totals;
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

  if (!amounts) return;

  await tx.delete(expenseItems).where(eq(expenseItems.expenseId, id));
  await tx.insert(expenseItems).values(
    data.items.map((item, index) => {
      const line = amounts.lines[index];
      return {
        // A line keeps its id across saves, so a form that was loaded before
        // another save can still name it.
        ...(line.storedId && { id: line.storedId }),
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

type StoredLine = typeof expenseItems.$inferSelect;

async function storedLines(tx: ExpenseTx, id: string): Promise<StoredLine[]> {
  return tx
    .select()
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, id))
    .orderBy(asc(expenseItems.sortOrder));
}

/** `storedId` is the stored line a sent line stands for, if it has one. */
type LineAmounts = {
  storedId?: string;
  taxAmount: string;
  lineTotal: string;
};

const toCents = (amount: string) => Math.round(Number(amount) * 100);
const fromCents = (cents: number) => (cents / 100).toFixed(2);

/**
 * Amounts of every sent line, and the header totals. A line with the same
 * quantity, price and rate as the stored line it names by id (under the same
 * tax mode) keeps its stored amounts: they may not recompute exactly (for
 * example after they were set to a received document's total). Only the other
 * lines are recomputed. When the same stored lines are all sent unchanged
 * (in any order), the stored header stays too.
 */
function resolveAmounts(
  sent: Parsed["items"],
  stored: StoredLine[],
  mode: { sent: boolean; stored: boolean },
  header: { subtotal: string; taxAmount: string; total: string },
): { lines: LineAmounts[]; totals: typeof header } {
  let net = 0;
  let tax = 0;
  let unchanged = sent.length === stored.length;
  const matched = matchStoredLines(sent, stored);
  const lines = sent.map((item, i): LineAmounts => {
    const was = matched[i];
    const same = keepsStoredAmounts(item, was, mode.sent === mode.stored);
    if (!same) unchanged = false;
    const line =
      same && was
        ? was
        : calculateLineTotal({
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            taxRate: item.taxRate,
            usesInclusiveTax: mode.sent,
          });
    tax += toCents(line.taxAmount);
    net += toCents(line.lineTotal) - toCents(line.taxAmount);
    return {
      storedId: was?.id,
      taxAmount: line.taxAmount,
      lineTotal: line.lineTotal,
    };
  });
  return {
    lines,
    totals: unchanged
      ? header
      : {
          subtotal: fromCents(net),
          taxAmount: fromCents(tax),
          total: fromCents(net + tax),
        },
  };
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

  const [existing] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.orgId, org.id)));
  if (!existing) return fail("notFound");

  // A supplier credit note has negative lines and amounts that come from the
  // tax office: only its other fields can change, its lines stay as stored.
  const isCredit = Number(existing.total) < 0;
  const sentLines = String(formData.get("items") ?? "[]").trim();
  if (isCredit && sentLines !== "" && sentLines !== "[]") {
    return fail("amountLocked");
  }
  const form = parseForm(formData);
  if (!form.ok) return form.result;
  const { data } = form;
  const sentVersion = formData.get("version");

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

  // No lines sent: valid only when the stored expense has none or is a
  // supplier credit note (checked in the transaction). The stored amounts then stay.
  const hasLines = data.items.length > 0;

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

      const stored = await storedLines(tx, id);
      if (!hasLines && stored.length > 0 && !isCredit) {
        return fail("itemsRequired");
      }

      // Lines that did not change keep their stored amounts.
      const amounts = hasLines
        ? resolveAmounts(
            data.items,
            stored,
            { sent: data.usesInclusiveTax, stored: locked.usesInclusiveTax },
            {
              subtotal: locked.subtotal,
              taxAmount: locked.taxAmount,
              total: locked.total,
            },
          )
        : null;

      const next = {
        total: amounts?.totals.total ?? locked.total,
        currencyCode: data.currencyCode,
      };
      if (await isAmountEditBlocked(org.id, id, locked, next, tx)) {
        return fail("amountLocked");
      }

      await writeExpense(tx, org.id, id, {
        data,
        amounts,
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
