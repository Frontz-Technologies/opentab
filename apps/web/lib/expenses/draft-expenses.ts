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
import {
  organisationCountry,
  selectContactsWithVat,
  withVatNumber,
  type ContactWithVat,
} from "@/lib/contacts";
import {
  nextSequenceNumbers,
  numberLandedRows,
  pendingNumber,
} from "@/lib/sequences";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";
import { getFxRateWithFallback } from "@/lib/fx";
import { assertOutsideTenantScope } from "@/lib/tenancy";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import {
  assertExpenseCategoryInOrg,
  ContactNotFoundError,
} from "@/lib/security";
import {
  decimalInput,
  expenseFieldsSchema,
  lineSchema,
  overflowOfSaved,
  addAmountIssues,
} from "@/lib/entities";
import { negateAmount } from "./negate-draft";

const draftExpenseItemSchema = lineSchema.extend({
  sortOrder: z.coerce.number().int().min(0).default(0),
  // The tax authority's own VAT for the line, kept as sent so that cents match
  // the source. Only used on exclusive-tax drafts; otherwise it is derived.
  // Left out means "work it out"; empty or null is refused.
  taxAmount: decimalInput(2).optional(),
});

// Extends createExpenseSchema so new fields aren't stripped by .parse().
// categoryId optional for non-form callers; items default sortOrder to 0.
const draftFieldsSchema = expenseFieldsSchema.extend({
  categoryId: z.string().uuid().optional().or(z.literal("")),
  items: z.array(draftExpenseItemSchema).min(1),
});

// The amounts that are saved, with a line's own tax amount, must fit the columns.
export const createDraftExpenseInputSchema = draftFieldsSchema.superRefine(
  (data, ctx) =>
    addAmountIssues(
      overflowOfSaved(
        data.items.map((i) => draftLine(i, data.usesInclusiveTax)),
        () => draftTotals(data),
      ),
      ctx,
    ),
);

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

type DraftData = z.output<typeof draftFieldsSchema>;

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

/**
 * Subtotal, VAT and total of lines as the save computes them, or null when the
 * lines are not valid. For a check that must see the total Save will book.
 */
export function draftTotalsOf(items: unknown, usesInclusiveTax: boolean) {
  const parsed = z.array(draftExpenseItemSchema).min(1).safeParse(items);
  if (!parsed.success) return null;
  return sumLines(parsed.data.map((i) => draftLine(i, usesInclusiveTax)));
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
  /** The organisation currency the rate was taken against. */
  baseCurrency: string;
}

/** What the reads of a draft found: the input, its contact and the organisation currency. */
export interface DraftReads {
  data: DraftData;
  contact: ContactWithVat | undefined;
  orgDefaultCurrency: string;
}

/**
 * The reads of a draft: contact, category check and the currency of the
 * organisation. Only database reads, so it may run in a scope; the rate comes
 * after it closed (`priceDraft`).
 */
export async function readDraftInputs(
  db: Db,
  orgId: string,
  input: CreateDraftExpenseInput,
): Promise<DraftReads> {
  const data = createDraftExpenseInputSchema.parse(input);
  const contactId = data.contactId || "";
  const [contact] = contactId
    ? await selectContactsWithVat(db, await organisationCountry(db, orgId))
        .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)))
        .limit(1)
        .then((rows) => rows.map(withVatNumber))
    : [];

  // Schema accepts any UUID; check org membership before insert so a cross-org
  // id fails here, not as an opaque FK error.
  if (data.categoryId) {
    await assertExpenseCategoryInOrg(db, data.categoryId, orgId);
  }

  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId))
    .limit(1);
  return {
    data,
    contact,
    orgDefaultCurrency: org?.defaultCurrency ?? "EUR",
  };
}

/**
 * Totals and the FX rate of a draft. The rate is a network call: never inside
 * a scope.
 */
export async function priceDraft({
  data,
  contact,
  orgDefaultCurrency,
}: DraftReads): Promise<PreparedDraftExpense> {
  assertOutsideTenantScope("The exchange rate");
  const totals = draftTotals(data);

  const resolvedCurrency =
    data.currencyCode || contact?.defaultCurrency || "EUR";

  // Snapshot the FX rate at save time so historical reports stay stable if ECB
  // revises a published rate.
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
    baseCurrency: orgDefaultCurrency,
  };
}

/**
 * The reads and lookups of a draft, then its rate. Pass a `db` that is not an
 * open scope (the rate is a network call); inside a scope call
 * `readDraftInputs`, close it, then `priceDraft`. Call before
 * `insertDraftExpense`.
 */
export async function prepareDraftExpense(
  db: Db,
  orgId: string,
  input: CreateDraftExpenseInput,
): Promise<PreparedDraftExpense> {
  return priceDraft(await readDraftInputs(db, orgId, input));
}

type Executor = Db;

/** The lock holds the currency still until the expense is saved; a rate taken against another currency is refused. */
async function assertSameBaseCurrency(
  db: Db,
  orgId: string,
  baseCurrency: string,
): Promise<void> {
  const [org] = await db
    .select({ base: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId))
    .for("key share");
  if ((org?.base ?? "EUR") !== baseCurrency) {
    throw new Error(
      "The organisation currency changed while the expense was being prepared",
    );
  }
}

/**
 * Inserts the expense and items in one transaction, with a placeholder number.
 * A repeat under an idempotency key returns the existing expense; `created`
 * says which.
 */
export async function insertDraftExpense(
  exec: Executor,
  orgId: string,
  prepared: PreparedDraftExpense,
  options: DraftExpenseOptions = {},
) {
  const { data, totals } = prepared;
  const key = options.importIdempotencyKey;
  await assertSameBaseCurrency(exec, orgId, prepared.baseCurrency);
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
      // Empty string falls through to contact lookup, not NULL; pass " " to
      // clear a contact-derived name.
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
  db: Db,
  orgId: string,
  input: CreateDraftExpenseInput,
  options: DraftExpenseOptions = {},
) {
  const prepared = await prepareDraftExpense(db, orgId, input);
  // The assistant's card showed this contact: a draft saved without it would
  // differ from what the user approved.
  if (input.contactId && !prepared.contactId) {
    throw new ContactNotFoundError();
  }
  return db.transaction(async (tx) => {
    const { expense } = await insertDraftExpense(tx, orgId, prepared, options);
    return { expense };
  });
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
 * Validates items as exclusive-tax draft lines and returns their lines and sums
 * as 2-decimal strings. Pure: no database access.
 */
export function prepareLineReplacement(
  items: z.input<typeof draftExpenseItemSchema>[],
): PreparedLineReplacement {
  const parsed = z.array(draftExpenseItemSchema).min(1).parse(items);
  const lines = parsed.map((item) => draftLine(item, false));
  return { items: parsed, lines, ...sumLines(lines) };
}

/**
 * Replaces an expense's lines and recomputes subtotal and VAT. Returns false
 * and changes nothing when the lines don't add up to expectedTotal. The caller
 * holds the expense lock.
 */
export async function replaceExpenseLines(
  db: Db,
  orgId: string,
  expenseId: string,
  items: z.input<typeof draftExpenseItemSchema>[],
  expectedTotal: string,
): Promise<boolean> {
  return writePreparedLineReplacement(
    db,
    orgId,
    expenseId,
    prepareLineReplacement(items),
    expectedTotal,
  );
}

/**
 * Writes a prepared replacement onto the expense. Returns false, touching
 * nothing, if the expense is not in orgId or (unless `setTotal`) the total
 * misses expectedTotal. `credit` negates amounts and expectedTotal is then
 * negative; `setTotal` makes the total expectedTotal. Caller holds the expense
 * lock.
 */
export async function writePreparedLineReplacement(
  db: Db,
  orgId: string,
  expenseId: string,
  prepared: PreparedLineReplacement,
  expectedTotal: string,
  options: { credit?: boolean; setTotal?: boolean } = {},
): Promise<boolean> {
  const sign = (amount: string) =>
    options.credit ? negateAmount(amount) : amount;
  if (sign(prepared.total) !== sumMoney([expectedTotal])) return false;

  const updated = await db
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

  await db.delete(expenseItems).where(eq(expenseItems.expenseId, expenseId));
  for (const [index, item] of prepared.items.entries()) {
    await db.insert(expenseItems).values({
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
