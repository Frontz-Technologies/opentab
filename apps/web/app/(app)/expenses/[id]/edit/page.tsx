import { can } from "@/lib/permissions";
import { getTranslations } from "next-intl/server";
import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { ArrowLeft } from "lucide-react";
import { eq, and, asc } from "drizzle-orm";
import {
  contacts,
  expenses,
  expenseItems,
  expenseCategories,
  expenseGroups,
} from "@opentab/db/schema";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { getCountryProvider } from "@/lib/country";
import { hasOpenAmountMismatch, isAmountLocked } from "@/lib/documents";
import { ensureCategoriesSeeded } from "@/lib/expenses";
import { expenseVersion } from "../../update-expense";
import { ExpenseEditForm } from "./expense-edit-form";

export default async function EditExpensePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect("/login");
  if (!z.string().uuid().safeParse(id).success) notFound();

  const [expense] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.orgId, session.org.id)));
  if (!expense) notFound();
  // Accountants read expenses but do not change them.
  if (!can(session.role, "books.write")) redirect(`/expenses/${id}`);

  const t = await getTranslations("expenses");
  const orgId = session.org.id;

  // A new organisation has no categories until one is first needed.
  await ensureCategoriesSeeded(orgId, session.org.countryCode);

  const [
    items,
    locked,
    hasAmountMismatchFlag,
    supplierContacts,
    groups,
    categories,
  ] = await Promise.all([
    db
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, id))
      .orderBy(asc(expenseItems.sortOrder)),
    isAmountLocked(orgId, { expenseId: id }),
    hasOpenAmountMismatch(orgId, id),
    selectContactsWithVat(db, session.org.countryCode)
      .where(eq(contacts.orgId, orgId))
      .orderBy(contacts.displayName)
      .then((rows) => rows.map(withVatNumber)),
    db
      .select()
      .from(expenseGroups)
      .where(eq(expenseGroups.active, true))
      .orderBy(asc(expenseGroups.sortOrder)),
    db
      .select()
      .from(expenseCategories)
      .where(
        and(
          eq(expenseCategories.orgId, orgId),
          eq(expenseCategories.active, true),
        ),
      )
      .orderBy(asc(expenseCategories.sortOrder)),
  ]);

  const provider = getCountryProvider(session.org.countryCode ?? null);

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-3">
        <Link
          href={`/expenses/${id}`}
          className="text-on-surface/50 hover:text-on-surface transition-colors"
          aria-label={expense.expenseNumber}
        >
          <ArrowLeft className="h-6 w-6" />
        </Link>
        <h1 className="font-headline text-2xl font-bold text-on-surface">
          {t("editExpense")} {expense.expenseNumber}
        </h1>
      </div>
      <ExpenseEditForm
        expenseId={id}
        version={expenseVersion(expense)}
        savedTotal={expense.total}
        savedSubtotal={expense.subtotal}
        savedTax={expense.taxAmount}
        // A supplier credit note shows its saved amounts: its lines stay as stored.
        hasItems={items.length > 0 && Number(expense.total) >= 0}
        locked={locked}
        hasAmountMismatchFlag={hasAmountMismatchFlag}
        contacts={supplierContacts}
        groups={groups}
        categories={categories}
        defaultCurrency={session.org.defaultCurrency}
        defaultTaxRate={String(provider.getDefaultVatRate())}
        initial={{
          contactId: expense.contactId ?? "",
          contactName: expense.contactName ?? "",
          contactVatNumber: expense.contactVatNumber ?? "",
          categoryId: expense.categoryId ?? "",
          expenseDate: expense.expenseDate,
          paymentDate: expense.paymentDate ?? "",
          currencyCode: expense.currencyCode.toUpperCase(),
          usesInclusiveTax: expense.usesInclusiveTax,
          supplierInvoiceNumber: expense.supplierInvoiceNumber ?? "",
          description: expense.description ?? "",
          notes: expense.notes ?? "",
          items: items.map((item, index) => ({
            // The stored id: the save matches lines by it.
            id: item.id,
            productId: "",
            sortOrder: index,
            name: item.name,
            description: item.description ?? "",
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            unit: "",
            taxCategory: "",
            taxRate: item.taxRate,
            taxAmount: item.taxAmount,
            lineTotal: item.lineTotal,
          })),
        }}
      />
    </div>
  );
}
