import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ALERT } from "@/app/(app)/documents/sale-detail-parts";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { getInboxDraft, type InboxDraft } from "@/lib/inbox";
import { can } from "@/lib/permissions";
import type { getSession } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { BillForm } from "./bill-form";
import { emptyFields, type BillFields } from "./form-values";
import { InboxFile } from "./inbox-file";
import { loadCreditTargets } from "./load-credit-targets";
import { loadFormLists } from "./load-form";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

/**
 * The form's fields for an unread file: only what was read is filled in. A
 * total that was not read leaves no line, never 0.00.
 */
function fieldsOfDraft(
  draft: InboxDraft,
  base: string,
  today: string,
): BillFields {
  return {
    ...emptyFields(draft.currency?.toUpperCase() ?? base, today),
    expenseDate: draft.issueDate ?? "",
    supplierName: draft.supplierName ?? "",
    supplierVat: draft.supplierTaxId ?? "",
    supplierInvoiceNumber: draft.number ?? "",
    usesInclusiveTax: !!draft.total,
    items: draft.total
      ? [
          {
            id: draft.id,
            productId: "",
            sortOrder: 0,
            name: draft.fileName.slice(0, 255),
            description: "",
            quantity: "1",
            unitPrice: draft.total,
            unit: "",
            taxCategory: "standard",
            taxRate: "",
            taxAmount: "0",
            lineTotal: "0",
          },
        ]
      : [],
  };
}

/** `/expenses/new?inbox=<id>`: the bill of a file waiting in the inbox. */
export async function InboxBill({
  itemId,
  session,
}: {
  itemId: string | null;
  session: Session;
}) {
  const { org, user } = session;
  if (!itemId) notFound();
  if (!can(session.role, "books.write")) redirect("/inbox");
  const tenant = { orgId: org.id, userId: user.id };
  const draft = await inOrg(tenant, (db) => getInboxDraft(db, org.id, itemId));
  if (!draft) notFound();
  if ("booked" in draft) redirect(`/expenses/${draft.booked}`);

  const t = await getTranslations("expenses");
  const lists = await loadFormLists(org, user.id);
  const today = todayFor(await contextForWeb());
  const ask = !draft.creditNote && (draft.quote || draft.isReceipt);
  const credit = draft.creditNote
    ? { bills: await loadCreditTargets(tenant, t("title")) }
    : undefined;
  return (
    <div className="p-4 space-y-6 sm:p-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t(credit ? "creditForm.title" : "addExpense")}
      </h1>
      {credit && (
        <p role="status" className={ALERT}>
          {t("inbox.creditNote")}
        </p>
      )}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <div className="min-w-0 xl:order-2">
          <InboxFile
            name={draft.fileName}
            mimeType={draft.mimeType}
            href={draft.storageKey && `/api/files/${draft.storageKey}`}
          />
        </div>
        <div className="min-w-0">
          {draft.storageKey ? (
            <BillForm
              {...lists}
              initial={fieldsOfDraft(draft, org.defaultCurrency, today)}
              stored={{ recorded: false, extras: {} }}
              credit={credit}
              inbox={{
                id: draft.id,
                checkTotal: draft.totalUnchecked ? draft.total : null,
              }}
              ask={ask ? { quote: draft.quote, today } : undefined}
            />
          ) : (
            <div role="status" className={ALERT}>
              <p>{t("inbox.fileGone")}</p>
              <Link href="/expenses/new" className="underline">
                {t("inbox.uploadAgain")}
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
