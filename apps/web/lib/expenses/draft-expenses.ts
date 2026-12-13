import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  contacts,
  EXPENSE_SOURCE,
  expenses,
  expenseItems,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
import {
  nextSequenceNumbers,
  numberLandedRows,
  pendingNumber,
} from "@/lib/sequences";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { assertExpenseCategoryInOrg } from "@/lib/security";
import { createExpenseSchema } from "@/lib/entities";
import {
  moneyString,
  quantityString,
  taxRateString,
} from "@/lib/validation/money";

const draftExpenseItemSchema = z.object({
  sortOrder: z.coerce.number().int().min(0).default(0),
  name: z.string().min(1).max(255),
  description: z.string().optional().default(""),
  quantity: quantityString,
  unitPrice: moneyString,
  taxRate: taxRateString,
  // The tax authority's own VAT for the line, kept as sent so that cents match
  // the source. Only used on exclusive-tax drafts; otherwise it is derived.
  taxAmount: moneyString.optional(),
});

// Derived from the action-layer `createExpenseSchema` so a future field
// added there can't silently get stripped by this helper's `.parse()`.
// Two fields are deliberately overridden:
// - `categoryId`: optional here. Form callers pass it through the action
//   schema (which requires it); non-form callers like the AI tool may
//   omit it for early drafts.
// - `items`: uses `draftExpenseItemSchema`, which defaults `sortOrder` to
//   0 instead of requiring it (the form supplies sortOrder explicitly).
export const createDraftExpenseInputSchema = createExpenseSchema.extend({
  categoryId: z.string().uuid().optional().or(z.literal("")),
  items: z.array(draftExpenseItemSchema).min(1),
});

export type CreateDraftExpenseInput = z.infer<
  typeof createDraftExpenseInputSchema
>;

export interface DraftExpenseOptions {
  source?: string;
  /**
   * Makes the insert idempotent per organisation: a second insert with the
   * same key creates nothing and returns the existing expense.
   */
  importIdempotencyKey?: string;
}

type DraftData = z.output<typeof createDraftExpenseInputSchema>;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function draftLine(item: DraftData["items"][number], inclusive: boolean) {
  if (item.taxAmount !== undefined && !inclusive) {
    const net = round2(parseFloat(item.quantity) * parseFloat(item.unitPrice));
    const tax = parseFloat(item.taxAmount);
    return {
      netAmount: net.toFixed(2),
      taxAmount: tax.toFixed(2),
      lineTotal: round2(net + tax).toFixed(2),
    };
  }
  return calculateLineTotal({
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    taxRate: item.taxRate,
    usesInclusiveTax: inclusive,
  });
}

function draftTotals(data: DraftData) {
  let subtotal = 0;
  let taxAmount = 0;
  for (const item of data.items) {
    const line = draftLine(item, data.usesInclusiveTax);
    subtotal += parseFloat(line.netAmount);
    taxAmount += parseFloat(line.taxAmount);
  }
  subtotal = round2(subtotal);
  taxAmount = round2(taxAmount);
  return {
    subtotal: subtotal.toFixed(2),
    taxAmount: taxAmount.toFixed(2),
    total: round2(subtotal + taxAmount).toFixed(2),
  };
}

/** Everything `insertDraftExpense` needs, read or computed before any write. */
export interface PreparedDraftExpense {
  data: DraftData;
  contactId: string | null;
  contactDisplayName: string | null;
  contactVatNumber: string | null;
  totals: ReturnType<typeof draftTotals>;
  currencyCode: string;
  exchangeRate: string;
}

/**
 * The reads and lookups of a draft: contact, category check, totals and FX
 * rate. These use their own connections, so call this before opening a
 * transaction for `insertDraftExpense`, which takes the expense number.
 */
export async function prepareDraftExpense(
  orgId: string,
  input: CreateDraftExpenseInput,
): Promise<PreparedDraftExpense> {
  const data = createDraftExpenseInputSchema.parse(input);
  const contactId = data.contactId || "";
  const [contact] = contactId
    ? await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)))
        .limit(1)
    : [];

  // Validate categoryId belongs to the session org BEFORE the insert.
  // Contact is already same-org-scoped above, so its FK is verified
  // by the SELECT pattern. The schema accepts any UUID for
  // categoryId — without this check a cross-org id would hit the FK
  // constraint at write time (which throws an opaque DB error and
  // leaves no audit trail) or, worse, silently succeed if the row
  // exists.
  if (data.categoryId) {
    await assertExpenseCategoryInOrg(db, data.categoryId, orgId);
  }

  const totals = draftTotals(data);

  const resolvedCurrency =
    data.currencyCode || contact?.defaultCurrency || "EUR";

  // Snapshot the FX rate at save time so historical reports stay
  // stable even if ECB later revises a published rate. When the
  // expense currency matches the org default currency, getFxRate's
  // identity branch returns 1 — kept explicit so the fallthrough is
  // obvious to future readers.
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId))
    .limit(1);
  const orgDefaultCurrency = org?.defaultCurrency ?? "EUR";

  let exchangeRate = "1.000000";
  if (
    isSupportedCurrency(resolvedCurrency) &&
    isSupportedCurrency(orgDefaultCurrency)
  ) {
    const fx = await getFxRateWithFallback(
      new Date(`${data.expenseDate}T00:00:00Z`),
      resolvedCurrency as SupportedCurrencyCode,
      orgDefaultCurrency as SupportedCurrencyCode,
    );
    exchangeRate = fx.rate.toFixed(6);
  }

  return {
    data,
    contactId: contact?.id ?? null,
    contactDisplayName: contact?.displayName ?? null,
    contactVatNumber: contact?.vatNumber ?? null,
    totals,
    currencyCode: resolvedCurrency,
    exchangeRate,
  };
}

type Executor = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Inserts the expense and its items on `exec`, a transaction so that the
 * number, the expense and its items land together. The insert runs first with
 * a unique placeholder number and the number is taken only once the row has
 * landed. With an idempotency key, a repeat returns the existing expense,
 * takes no number and adds no items; `created` says which.
 */
export async function insertDraftExpense(
  exec: Executor,
  orgId: string,
  prepared: PreparedDraftExpense,
  options: DraftExpenseOptions = {},
) {
  const { data, totals } = prepared;
  const key = options.importIdempotencyKey;
  const [inserted] = await exec
    .insert(expenses)
    .values({
      orgId,
      contactId: prepared.contactId,
      categoryId: data.categoryId || null,
      expenseNumber: pendingNumber(),
      expenseDate: data.expenseDate,
      paymentDate: data.paymentDate || null,
      currencyCode: prepared.currencyCode,
      exchangeRate: prepared.exchangeRate,
      usesInclusiveTax: data.usesInclusiveTax,
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      total: totals.total,
      supplierInvoiceNumber: data.supplierInvoiceNumber || null,
      // Empty string is treated as "fall through to contact lookup",
      // not "force NULL". Callers that want to clear a contact-derived
      // name explicitly should pass " " or call updateExpense.
      contactName: data.contactName || prepared.contactDisplayName || null,
      contactVatNumber:
        data.contactVatNumber || prepared.contactVatNumber || null,
      description: data.description || null,
      notes: data.notes || null,
      source: options.source ?? EXPENSE_SOURCE.MANUAL,
      ...(key ? { importIdempotencyKey: key } : {}),
    })
    .onConflictDoNothing()
    .returning();

  if (!inserted) {
    if (!key) throw new Error("Expense insert returned no row");
    const [existing] = await exec
      .select()
      .from(expenses)
      .where(
        and(eq(expenses.orgId, orgId), eq(expenses.importIdempotencyKey, key)),
      );
    if (!existing) throw new Error("Expense insert returned no row");
    return { expense: existing, created: false };
  }

  const [expenseNumber] = await numberLandedRows(exec, {
    table: expenses,
    column: "expenseNumber",
    orgId,
    ids: [inserted.id],
    next: (count) => nextSequenceNumbers(exec, orgId, "expense", count),
  });

  for (const item of data.items) {
    const lineTotals = draftLine(item, data.usesInclusiveTax);

    await exec.insert(expenseItems).values({
      expenseId: inserted.id,
      sortOrder: item.sortOrder,
      name: item.name,
      description: item.description || null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate,
      taxAmount: lineTotals.taxAmount,
      lineTotal: lineTotals.lineTotal,
    });
  }

  return { expense: { ...inserted, expenseNumber }, created: true };
}

export async function createDraftExpense(
  orgId: string,
  input: CreateDraftExpenseInput,
  options: DraftExpenseOptions = {},
) {
  const prepared = await prepareDraftExpense(orgId, input);
  return db.transaction(async (tx) => {
    const { expense } = await insertDraftExpense(tx, orgId, prepared, options);
    return { expense };
  });
}

/**
 * Replaces the lines of an existing expense with `items`, computed as for a
 * new exclusive-tax draft, and sets its subtotal and VAT to match. The total
 * never changes: when the lines do not add up to `expectedTotal` it returns
 * false and changes nothing. The caller holds the expense lock.
 */
export async function replaceExpenseLines(
  tx: Pick<typeof db, "select" | "insert" | "update" | "delete">,
  orgId: string,
  expenseId: string,
  items: z.input<typeof draftExpenseItemSchema>[],
  expectedTotal: string,
): Promise<boolean> {
  const parsed = z.array(draftExpenseItemSchema).min(1).parse(items);
  const lines = parsed.map((item) => draftLine(item, false));
  const subtotal = round2(
    lines.reduce((sum, l) => sum + parseFloat(l.netAmount), 0),
  );
  const taxAmount = round2(
    lines.reduce((sum, l) => sum + parseFloat(l.taxAmount), 0),
  );
  const total = round2(subtotal + taxAmount).toFixed(2);
  if (total !== round2(Number(expectedTotal)).toFixed(2)) return false;

  await tx.delete(expenseItems).where(eq(expenseItems.expenseId, expenseId));
  for (const [index, item] of parsed.entries()) {
    await tx.insert(expenseItems).values({
      expenseId,
      sortOrder: item.sortOrder,
      name: item.name,
      description: item.description || null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate,
      taxAmount: lines[index].taxAmount,
      lineTotal: lines[index].lineTotal,
    });
  }
  await tx
    .update(expenses)
    .set({
      subtotal: subtotal.toFixed(2),
      taxAmount: taxAmount.toFixed(2),
      usesInclusiveTax: false,
      updatedAt: new Date(),
    })
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  return true;
}
