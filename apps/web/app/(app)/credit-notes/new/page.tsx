import { redirect } from "next/navigation";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { eq, and, desc, inArray } from "drizzle-orm";
import { Plus, UserPlus } from "lucide-react";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { contacts, invoiceItems, invoices } from "@opentab/db/schema";
import { isExternalInvoice, sharedRate } from "@/lib/invoicing";
import { getCountryProvider } from "@/lib/country";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { CreditNoteForm } from "./credit-note-form";
import { SaleCreditPage } from "./sale-credit-page";

export default async function NewCreditNotePage({
  searchParams,
}: {
  searchParams: Promise<{ invoiceId?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  if (DOCUMENT_READ_KINDS.includes("credit_note"))
    return (
      <SaleCreditPage
        session={session}
        invoiceId={(await searchParams).invoiceId}
      />
    );

  const t = await getTranslations("creditNotes");

  const clientContacts = await selectContactsWithVat(
    db,
    session.org.countryCode,
    {
      id: contacts.id,
      displayName: contacts.displayName,
      email: contacts.email,
    },
  )
    .where(
      and(
        eq(contacts.orgId, session.org.id),
        inArray(contacts.type, ["client", "both"]),
      ),
    )
    .orderBy(desc(contacts.createdAt))
    .then((rows) => rows.map(withVatNumber));

  // If invoiceId is supplied (from the "Issue Credit Note" entry path),
  // load the invoice to pre-fill the form.
  const params = await searchParams;
  let prefilledInvoice = null;
  if (params.invoiceId) {
    const [inv] = await db
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.id, params.invoiceId),
          eq(invoices.orgId, session.org.id),
        ),
      );
    // A credit note on an invoice issued elsewhere is refused: no prefill.
    prefilledInvoice = inv && !isExternalInvoice(inv) ? inv : null;
  }

  // The first line starts with the rate every line of the invoice has, and
  // with no rate when they differ. Without an invoice it starts with the
  // country's usual rate, as the invoice and quote forms do.
  let startRate = "";
  if (prefilledInvoice) {
    const lines = await db
      .select({ taxRate: invoiceItems.taxRate })
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, prefilledInvoice.id));
    startRate = sharedRate(lines) ?? "";
  } else {
    startRate = String(
      getCountryProvider(session.org.countryCode ?? null).getDefaultVatRate(),
    );
  }
  const today = todayFor(await contextForWeb());

  // No clients: render an empty state instead of a form. An empty <select>
  // would fail validation on submit.
  if (clientContacts.length === 0) {
    return (
      <div className="p-6">
        <div className="bg-surface-container rounded-xl p-10 flex flex-col items-center text-center">
          <UserPlus className="h-12 w-12 text-on-surface-variant mb-4" />
          <h1 className="font-headline text-xl font-semibold text-on-surface mb-2">
            {t("noContactsTitle")}
          </h1>
          <p className="text-on-surface-variant mb-6 max-w-md">
            {t("noContactsBody")}
          </p>
          <Link
            href="/contacts/new?return=/credit-notes/new"
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90"
          >
            <Plus className="h-[18px] w-[18px]" />
            {t("addFirstContact")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t("addCreditNote")}
      </h1>
      <CreditNoteForm
        contacts={clientContacts}
        defaultCurrency={session.org.defaultCurrency}
        prefilledInvoice={prefilledInvoice}
        startRate={startRate}
        today={today}
      />
    </div>
  );
}
