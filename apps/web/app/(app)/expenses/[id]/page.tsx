import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import {
  CARD,
  SaleLines,
  SalePayments,
} from "@/components/documents/sale-detail-parts";
import { Badge } from "@/components/ui/badge";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { isAmountLocked } from "@/lib/documents";
import { listDocumentFiles } from "@/lib/expenses/document-files";
import { can } from "@/lib/permissions";
import { getSession } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { activeCategories } from "../active-categories";
import { BILL_STATE_COLORS } from "../bill-state";
import { BillCreditLinks } from "./bill-credit-links";
import { BillFacts, BillNotices } from "./bill-facts";
import { BillFiles } from "./bill-files";
import { loadBill, type BillDetail } from "./bill-load";
import { ExpenseActions } from "./expense-actions";
import { ExpensePdfStatus } from "./expense-pdf-status";
import { SaveSupplierBanner } from "./save-supplier-banner";

function stateOf(bill: BillDetail) {
  if (bill.status === "void") return "void" as const;
  if (bill.kind !== "bill") return "credit" as const;
  if (bill.openBalance !== null && Number(bill.openBalance) === 0)
    return "paid" as const;
  return Number(bill.totals.paidTotal) > 0
    ? ("partly_paid" as const)
    : ("unpaid" as const);
}

async function Notes({ bill }: { bill: BillDetail }) {
  const t = await getTranslations("expenses");
  const texts = [
    { label: t("description"), text: bill.notes },
    { label: t("notes"), text: bill.internalNotes },
  ].filter((n) => n.text);
  if (texts.length === 0) return null;
  return (
    <div className={`${CARD} space-y-4`}>
      {texts.map((n) => (
        <div key={n.label}>
          <h3 className="font-label text-sm text-on-surface/60 mb-1">
            {n.label}
          </h3>
          <p className="text-on-surface text-sm whitespace-pre-wrap">
            {n.text}
          </p>
        </div>
      ))}
    </div>
  );
}

export default async function ExpenseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect("/login");
  const bill = await loadBill(id);
  if (!bill) notFound();

  const t = await getTranslations("expenses");
  const orgId = session.org.id;
  const tenant = { orgId, userId: session.user.id };
  const { files, locked } = await inOrg(tenant, async (db) => ({
    files: await listDocumentFiles(db, orgId, id),
    locked: await isAmountLocked(orgId, { expenseId: id }, db),
  }));
  const canEdit = can(session.role, "books.write") && bill.status !== "void";
  const categories = canEdit
    ? await activeCategories(orgId, session.org.countryCode)
    : undefined;
  const supplier = bill.contactName ?? bill.counterpartyName;
  const state = stateOf(bill);

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/expenses"
            aria-label={t("title")}
            className="text-on-surface/50 hover:text-on-surface transition-colors"
          >
            <ArrowLeft className="h-6 w-6" />
          </Link>
          {/* No number of our own: the supplier's, else who and when. */}
          <h1 className="font-headline text-2xl font-bold text-on-surface">
            {bill.number ??
              [supplier, bill.issueDate].filter(Boolean).join(", ")}
          </h1>
          <Badge className={BILL_STATE_COLORS[state]} variant="outline">
            {t(`state.${state}`)}
          </Badge>
        </div>
        {canEdit && (
          <ExpenseActions
            id={bill.id}
            kind={bill.kind as "bill" | "supplier_credit"}
            paid={Number(bill.totals.paidTotal) > 0}
            canRecordPayment={bill.allowedActions.includes("record_payment")}
            openBalance={bill.openBalance}
            currencyCode={bill.currencyCode}
            baseCurrency={session.org.defaultCurrency}
            today={todayFor(await contextForWeb())}
          />
        )}
      </div>

      <BillNotices bill={bill} locked={locked} />
      {/* SP4: the proof of an automatic payment with Undo, and "Paid on ...?", go here. */}

      {canEdit && !bill.contactId && bill.counterpartyName && (
        <SaveSupplierBanner
          documentId={bill.id}
          supplierName={bill.counterpartyName}
          supplierTaxId={bill.counterpartyTaxId}
        />
      )}
      <ExpensePdfStatus orgId={orgId} documentId={id} role={session.role} />

      <BillFacts bill={bill} categories={categories} />
      <SaleLines sale={bill} baseCurrency={session.org.defaultCurrency} />
      <SalePayments sale={bill} kind="bill" canWrite={canEdit} />
      <BillCreditLinks bill={bill} />
      <BillFiles documentId={bill.id} files={files} canEdit={canEdit} />
      <Notes bill={bill} />
    </div>
  );
}
