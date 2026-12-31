import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { isReceiptExtractionEnabled } from "@/lib/ai/settings";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { creditTargets } from "@/lib/expenses/credit-targets";
import { getSession } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { loadBill } from "../[id]/bill-load";
import { BillForm } from "./bill-form";
import { InboxBill } from "./inbox-bill";
import type { CreditTarget } from "./credit-bill-card";
import { emptyFields } from "./form-values";
import { fieldsLike } from "./stored-fields";
import { loadFormLists } from "./load-form";

type Params = Promise<Record<string, string | string[] | undefined>>;

const idOf = (value: unknown) => {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** The bills of the organisation as the credit form lists them. */
async function loadCreditTargets(
  tenant: { orgId: string; userId: string },
  untitled: string,
  billId?: string,
): Promise<CreditTarget[]> {
  const rows = await inOrg(tenant, (db) =>
    creditTargets(db, tenant.orgId, billId),
  );
  return rows.map((b) => ({
    ...b,
    label: [b.number ?? untitled, b.supplierName, b.issueDate]
      .filter(Boolean)
      .join(", "),
  }));
}

/**
 * A new expense; `?from=<id>` starts it like an earlier one, `?credit` makes a
 * supplier credit, `?credit=<bill id>` one for that bill.
 */
export default async function NewExpensePage({
  searchParams,
}: {
  searchParams: Params;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const t = await getTranslations("expenses");
  const { org } = session;
  const params = await searchParams;
  if (params.inbox !== undefined) {
    return <InboxBill itemId={idOf(params.inbox)} session={session} />;
  }
  const isCredit = params.credit !== undefined;
  const fromId = idOf(params.from);
  const from = fromId ? await loadBill(fromId) : null;

  const lists = await loadFormLists(org, session.user.id);
  // "Today" is the organisation's day, not the server's.
  const today = todayFor(await contextForWeb());
  let initial = emptyFields(org.defaultCurrency, today);
  if (from) initial = fieldsLike(from, initial);

  let credit;
  if (isCredit) {
    const billId = idOf(params.credit);
    const bills = await loadCreditTargets(
      { orgId: org.id, userId: session.user.id },
      t("title"),
      billId ?? undefined,
    );
    const bill = bills.find((b) => b.id === billId);
    if (billId && !bill) notFound();
    credit = { bills, billId: bill?.id };
    if (bill) {
      initial = {
        ...initial,
        contactId: bill.contactId ?? "",
        supplierName: bill.supplierName,
        supplierVat: bill.supplierTaxId,
        currencyCode: bill.currencyCode,
        categoryId: bill.categoryId ?? "",
      };
    }
  }

  return (
    <div className="p-4 space-y-6 sm:p-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t(isCredit ? "creditForm.title" : "addExpense")}
      </h1>
      <BillForm
        {...lists}
        initial={initial}
        stored={{ recorded: false, extras: {} }}
        credit={credit}
        aiExtractionAvailable={await isReceiptExtractionEnabled(org.id)}
      />
    </div>
  );
}
