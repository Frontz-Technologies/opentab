import { can } from "@/lib/permissions";
import { getTranslations } from "next-intl/server";
import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { ArrowLeft } from "lucide-react";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import {
  expenses,
  expenseItems,
  expenseAttachments,
  expenseCategories,
} from "@opentab/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { MoneyDisplay } from "@/components/ui/money-display";
import { NumberDisplay } from "@/components/ui/number-display";
import { MoneyWithBase } from "@/components/ui/money-with-base";
import { ExpenseActions } from "./expense-actions";
import { ExpenseAttachments } from "./expense-attachments";
import { SaveSupplierBanner } from "./save-supplier-banner";
import { ExpensePdfStatus } from "./expense-pdf-status";

async function loadCategoryName(
  orgId: string,
  categoryId: string | null,
): Promise<string | null> {
  if (!categoryId) return null;
  const [cat] = await db
    .select()
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.id, categoryId),
        eq(expenseCategories.orgId, orgId),
      ),
    );
  return cat?.name ?? null;
}

export default async function ExpenseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect("/login");
  if (!z.string().uuid().safeParse(id).success) notFound();

  const t = await getTranslations("expenses");

  const [expense] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.orgId, session.org.id)));

  if (!expense) notFound();

  const items = await db
    .select()
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, id))
    .orderBy(asc(expenseItems.sortOrder));

  const attachments = await db
    .select()
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, id));

  const categoryName = await loadCategoryName(
    session.org.id,
    expense.categoryId,
  );

  const supplier = expense.contactName ?? "—";

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/expenses"
            className="text-on-surface/50 hover:text-on-surface transition-colors"
          >
            <ArrowLeft className="h-6 w-6" />
          </Link>
          <h1 className="font-headline text-2xl font-bold text-on-surface">
            {expense.expenseNumber}
          </h1>
        </div>
        <ExpenseActions
          expense={expense}
          canEdit={can(session.role, "books.write")}
        />
      </div>

      {expense.source === "ai_extract" &&
        !expense.contactId &&
        expense.contactName && (
          <SaveSupplierBanner
            expenseId={expense.id}
            supplierName={expense.contactName}
            supplierVat={expense.contactVatNumber}
          />
        )}

      <ExpensePdfStatus
        orgId={session.org.id}
        expenseId={expense.id}
        role={session.role}
      />

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <div className="grid grid-cols-2 gap-6">
          <div>
            <h3 className="font-label text-sm text-on-surface/60 mb-1">
              {t("supplier")}
            </h3>
            <p className="text-on-surface font-medium">{supplier}</p>
            {expense.contactVatNumber && (
              <p className="text-on-surface/60 text-sm font-mono">
                {expense.contactVatNumber}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <div>
              <span className="font-label text-sm text-on-surface/60">
                {t("expenseDate")}:
              </span>{" "}
              <span className="text-on-surface text-sm">
                {expense.expenseDate}
              </span>
            </div>
            {expense.paymentDate && (
              <div>
                <span className="font-label text-sm text-on-surface/60">
                  {t("paymentDate")}:
                </span>{" "}
                <span className="text-on-surface text-sm">
                  {expense.paymentDate}
                </span>
              </div>
            )}
            {categoryName && (
              <div>
                <span className="font-label text-sm text-on-surface/60">
                  {t("category")}:
                </span>{" "}
                <span className="text-on-surface text-sm">{categoryName}</span>
              </div>
            )}
            {expense.supplierInvoiceNumber && (
              <div>
                <span className="font-label text-sm text-on-surface/60">
                  {t("supplierInvoiceNumber")}:
                </span>{" "}
                <span className="text-on-surface text-sm font-mono">
                  {expense.supplierInvoiceNumber}
                </span>
              </div>
            )}
            <div>
              <span className="font-label text-sm text-on-surface/60">
                {t("source")}:
              </span>{" "}
              <span className="text-on-surface text-sm capitalize">
                {expense.source}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="bg-surface-container rounded-xl p-6">
        {items.length > 0 && (
          <>
            <h3 className="font-headline text-lg font-semibold text-on-surface mb-4">
              {t("lineItems")}
            </h3>
            <table className="w-full">
              <thead>
                <tr className="border-b border-on-surface/10">
                  <th className="text-left px-2 py-2 font-label text-sm text-on-surface/60">
                    {t("itemName")}
                  </th>
                  <th className="text-right px-2 py-2 font-label text-sm text-on-surface/60">
                    {t("quantity")}
                  </th>
                  <th className="text-right px-2 py-2 font-label text-sm text-on-surface/60">
                    {t("unitPrice")}
                  </th>
                  <th className="text-right px-2 py-2 font-label text-sm text-on-surface/60">
                    {t("taxRate")}
                  </th>
                  <th className="text-right px-2 py-2 font-label text-sm text-on-surface/60">
                    {t("lineTotal")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b border-on-surface/5">
                    <td className="px-2 py-3">
                      <p className="text-on-surface text-sm font-medium">
                        {item.name}
                      </p>
                      {item.description && (
                        <p className="text-on-surface/50 text-xs">
                          {item.description}
                        </p>
                      )}
                    </td>
                    <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                      <NumberDisplay value={item.quantity} />
                    </td>
                    <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                      <MoneyDisplay
                        amount={item.unitPrice}
                        currencyCode={expense.currencyCode}
                      />
                    </td>
                    <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                      <NumberDisplay value={item.taxRate} />%
                    </td>
                    <td className="px-2 py-3 text-right text-sm font-mono text-on-surface font-medium">
                      <MoneyDisplay
                        amount={item.lineTotal}
                        currencyCode={expense.currencyCode}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        <div className="flex justify-end mt-4">
          <div className="w-64 space-y-1 text-sm">
            <div className="flex justify-between text-on-surface/60">
              <span>{t("subtotal")}</span>
              <span className="font-mono">
                <MoneyDisplay
                  amount={expense.subtotal}
                  currencyCode={expense.currencyCode}
                />
              </span>
            </div>
            <div className="flex justify-between text-on-surface/60">
              <span>{t("taxAmount")}</span>
              <span className="font-mono">
                <MoneyDisplay
                  amount={expense.taxAmount}
                  currencyCode={expense.currencyCode}
                />
              </span>
            </div>
            <div className="flex justify-between text-on-surface font-semibold border-t border-on-surface/10 pt-1">
              <span>{t("total")}</span>
              <MoneyWithBase
                amount={expense.total}
                currencyCode={expense.currencyCode}
                exchangeRate={expense.exchangeRate}
                baseCurrency={session.org.defaultCurrency}
                className="font-mono"
              />
            </div>
          </div>
        </div>
      </div>

      <ExpenseAttachments
        expenseId={expense.id}
        attachments={attachments}
        canEdit={can(session.role, "books.write")}
      />

      {(expense.description || expense.notes) && (
        <div className="bg-surface-container rounded-xl p-6 space-y-4">
          {expense.description && (
            <div>
              <h3 className="font-label text-sm text-on-surface/60 mb-1">
                {t("description")}
              </h3>
              <p className="text-on-surface text-sm whitespace-pre-wrap">
                {expense.description}
              </p>
            </div>
          )}
          {expense.notes && (
            <div>
              <h3 className="font-label text-sm text-on-surface/60 mb-1">
                {t("notes")}
              </h3>
              <p className="text-on-surface text-sm whitespace-pre-wrap">
                {expense.notes}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
