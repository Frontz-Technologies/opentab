import Link from "next/link";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import {
  asksPaidOnDocumentDate,
  hasOpenAmountMismatch,
  isAmountLocked,
} from "@/lib/inbox";
import { can } from "@/lib/permissions";
import { getSession } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { BillForm } from "../../new/bill-form";
import type { PaidOnMode } from "../../new/details-card";
import { fieldsOfBill } from "../../new/stored-fields";
import { loadFormLists } from "../../new/load-form";
import { loadBill, type BillDetail } from "../bill-load";

/** A payment is a date only while the bill has none or one that pays it whole. */
function paidOnModeOf(bill: BillDetail): PaidOnMode {
  if (bill.kind !== "bill") return "none";
  if (bill.paidOn) return "field";
  return Number(bill.totals.paidTotal) > 0 ? "inParts" : "field";
}

export default async function EditExpensePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect("/login");
  if (!can(session.role, "books.write")) redirect(`/expenses/${id}`);
  const bill = await loadBill(id);
  if (!bill) notFound();
  // A deleted expense stays readable; nothing of it changes.
  if (bill.status === "void") redirect(`/expenses/${id}`);

  const t = await getTranslations("expenses");
  const { org } = session;
  const tenant = { orgId: org.id, userId: session.user.id };
  const { locked, mismatch, asks } = await inOrg(tenant, async (db) => ({
    asks:
      bill.kind === "bill" && Number(bill.openBalance) > 0
        ? await asksPaidOnDocumentDate(db, org.id, id)
        : null,
    locked: await isAmountLocked(org.id, id, db),
    mismatch: await hasOpenAmountMismatch(org.id, id, db),
  }));
  const lists = await loadFormLists(org, session.user.id);
  const today = todayFor(await contextForWeb());
  const { fields, stored } = fieldsOfBill(bill, org.defaultCurrency);

  return (
    <div className="p-4 space-y-6 sm:p-6">
      <div className="flex items-center gap-3">
        <Link
          href={`/expenses/${id}`}
          aria-label={t("title")}
          className="text-on-surface/50 hover:text-on-surface transition-colors"
        >
          <ArrowLeft className="h-6 w-6" />
        </Link>
        <h1 className="font-headline text-2xl font-bold text-on-surface">
          {t("editExpense")}
        </h1>
      </div>
      <BillForm
        {...lists}
        initial={fields}
        stored={stored}
        ask={asks ? { ...asks, today } : undefined}
        edit={{
          id: bill.id,
          kind: bill.kind as "bill" | "supplier_credit",
          version: bill.version,
          paidOnMode: paidOnModeOf(bill),
          locked,
          mismatch,
        }}
      />
    </div>
  );
}
