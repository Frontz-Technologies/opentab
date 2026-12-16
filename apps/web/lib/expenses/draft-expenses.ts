import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  contacts,
  EXPENSE_SOURCE,
  expenses,
  expenseItems,
  invoiceSequences,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { formatInvoiceNumber } from "@/lib/invoicing/numbering";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { assertExpenseCategoryInOrg } from "@/lib/security";
import { createExpenseSchema } from "@/lib/entities";
import { negateAmount } from "./negate-draft";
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

async function getOrCreateExpenseSequence(orgId: string) {
  const [existing] = await db
    .select()
    .from(invoiceSequences)
    .where(
      and(
        eq(invoiceSequences.orgId, orgId),
        eq(invoiceSequences.type, "expense"),
      ),
    );

  if (existing) {
    return existing;
  }

  const [created] = await db
    .insert(invoiceSequences)
    .values({
      orgId,
      type: "expense",
      prefix: "EXP-",
    })
    .returning();

  return created;
}

async function generateExpenseNumber(orgId: string) {
  await getOrCreateExpenseSequence(orgId);

  return db.transaction(async (tx) => {
    const [sequence] = await tx
      .select()
      .from(invoiceSequences)
      .where(
        and(
          eq(invoiceSequences.orgId, orgId),
          eq(invoiceSequences.type, "expense"),
        ),
      )
      .for("update");

    const expenseNumber = formatInvoiceNumber({
      prefix: sequence.prefix,
      nextNumber: sequence.nextNumber,
      digitCount: sequence.digitCount,
      includeYear: sequence.includeYear,
    });

    await tx
      .update(invoiceSequences)
      .set({ nextNumber: sequence.nextNumber + 1 })
      .where(
        and(
          eq(invoiceSequences.id, sequence.id),
          eq(invoiceSequences.orgId, orgId),
        ),
      );

    return expenseNumber;
  });
}

export interface DraftExpenseOptions {
  source?: string;
  /**
   * Makes the insert idempotent per organisation: a second insert with the
   * same key creates nothing and returns the existing expense.
   */
  importIdempotencyKey?: string;
}

type DraftData = z.output<typeof createDraftExpenseInputSchema>;

/** Exact sum of 2-decimal amounts in whole cents, as the invoice totals add. */
function sumMoney(amounts: string[]): string {
  return calculateInvoiceTotals(
    amounts.map((unitPrice) => ({ quantity: "1", unitPrice, taxRate: "0" })),
    false,
  ).subtotal;
}

function draftLine(item: DraftData["items"][number], inclusive: boolean) {
  if (item.taxAmount !== undefined && !inclusive) {
    const { netAmount } = calculateLineTotal({
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: "0",
      usesInclusiveTax: false,
    });
    const taxAmount = sumMoney([item.taxAmount]);
    return {
      netAmount,
      taxAmount,
      lineTotal: sumMoney([netAmount, taxAmount]),
    };
  }
  return calculateLineTotal({
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    taxRate: item.taxRate,
    usesInclusiveTax: inclusive,
  });
}

/** Subtotal, VAT and total of computed lines, added in whole cents. */
function sumLines(lines: ReturnType<typeof draftLine>[]) {
  const subtotal = sumMoney(lines.map((l) => l.netAmount));
  const taxAmount = sumMoney(lines.map((l) => l.taxAmount));
  return { subtotal, taxAmount, total: sumMoney([subtotal, taxAmount]) };
}

function draftTotals(data: DraftData) {
  return sumLines(data.items.map((i) => draftLine(i, data.usesInclusiveTax)));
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
  expenseNumber: string;
}

/**
 * The reads and lookups of a draft: contact, category check, totals, FX rate
 * and the next expense number. These use their own connections, so call this
 * before opening a transaction for `insertDraftExpense`.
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
    expenseNumber: await generateExpenseNumber(orgId),
  };
}

type Executor = Pick<typeof db, "insert" | "select">;

/**
 * Inserts the expense and its items on `exec` (the shared connection, or a
 * transaction so that both land together). With an idempotency key, a repeat
 * returns the existing expense and adds no items; `created` says which.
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
      expenseNumber: prepared.expenseNumber,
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

  return { expense: inserted, created: true };
}

export async function createDraftExpense(
  orgId: string,
  input: CreateDraftExpenseInput,
  options: DraftExpenseOptions = {},
) {
  const prepared = await prepareDraftExpense(orgId, input);
  const { expense } = await insertDraftExpense(db, orgId, prepared, options);
  return { expense };
}

/** Everything a line replacement needs, computed before any write. */
export interface PreparedLineReplacement {
  items: z.output<typeof draftExpenseItemSchema>[];
  lines: ReturnType<typeof draftLine>[];
  subtotal: string;
  taxAmount: string;
  total: string;
}

/**
 * Validates `items` as exclusive-tax draft lines and computes their lines and
 * the sums they produce, as 2-decimal strings. Pure — no database access; the caller decides what
 * to do with the totals.
 */
export function prepareLineReplacement(
  items: z.input<typeof draftExpenseItemSchema>[],
): PreparedLineReplacement {
  const parsed = z.array(draftExpenseItemSchema).min(1).parse(items);
  const lines = parsed.map((item) => draftLine(item, false));
  return { items: parsed, lines, ...sumLines(lines) };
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
  return writePreparedLineReplacement(
    tx,
    orgId,
    expenseId,
    prepareLineReplacement(items),
    expectedTotal,
  );
}

/**
 * Writes the lines and totals of a `prepared` replacement onto the expense:
 * the old lines go, the prepared ones land, and subtotal and VAT match them.
 * Unless `setTotal`, the total never changes: when the prepared total does
 * not add up to `expectedTotal` it returns false and changes nothing. With
 * `credit` every amount is written negated and `expectedTotal` is the
 * negative total; with `setTotal` the expense total becomes `expectedTotal`.
 * It returns false, touching no lines, when the expense is not in `orgId`.
 * The caller holds the expense lock.
 */
export async function writePreparedLineReplacement(
  tx: Pick<typeof db, "select" | "insert" | "update" | "delete">,
  orgId: string,
  expenseId: string,
  prepared: PreparedLineReplacement,
  expectedTotal: string,
  options: { credit?: boolean; setTotal?: boolean } = {},
): Promise<boolean> {
  const sign = (amount: string) =>
    options.credit ? negateAmount(amount) : amount;
  if (sign(prepared.total) !== sumMoney([expectedTotal])) return false;

  const updated = await tx
    .update(expenses)
    .set({
      subtotal: sign(prepared.subtotal),
      taxAmount: sign(prepared.taxAmount),
      usesInclusiveTax: false,
      ...(options.setTotal ? { total: sign(prepared.total) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)))
    .returning({ id: expenses.id });
  if (updated.length === 0) return false;

  await tx.delete(expenseItems).where(eq(expenseItems.expenseId, expenseId));
  for (const [index, item] of prepared.items.entries()) {
    await tx.insert(expenseItems).values({
      expenseId,
      sortOrder: item.sortOrder,
      name: item.name,
      description: item.description || null,
      quantity: item.quantity,
      unitPrice: sign(item.unitPrice),
      taxRate: item.taxRate,
      taxAmount: sign(prepared.lines[index].taxAmount),
      lineTotal: sign(prepared.lines[index].lineTotal),
    });
  }
  return true;
}
