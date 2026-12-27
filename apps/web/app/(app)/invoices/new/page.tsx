import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { contacts, products } from "@opentab/db/schema";
import { eq, and, desc, inArray } from "drizzle-orm";
import { getCountryProvider } from "@/lib/country";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { InvoiceForm } from "./invoice-form";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { can } from "@/lib/permissions";
import { SaleForm } from "./sale-form";

export default async function NewInvoicePage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const sale = DOCUMENT_READ_KINDS.includes("invoice");
  // Someone who may only read does not make invoices.
  if (sale && !can(session.role, "books.write")) redirect("/invoices");

  const t = await getTranslations("invoices");

  const clientContacts = await selectContactsWithVat(
    db,
    session.org.countryCode,
  )
    .where(
      and(
        eq(contacts.orgId, session.org.id),
        inArray(contacts.type, ["client", "both"]),
      ),
    )
    .orderBy(desc(contacts.createdAt))
    .then((rows) => rows.map(withVatNumber));

  const activeProducts = await db
    .select()
    .from(products)
    .where(and(eq(products.orgId, session.org.id), eq(products.active, true)))
    .orderBy(products.name);

  const provider = getCountryProvider(session.org.countryCode ?? null);
  const defaultTaxRate = String(provider.getDefaultVatRate());
  const today = todayFor(await contextForWeb());

  return (
    <div className="p-6 space-y-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t("addInvoice")}
      </h1>
      {sale ? (
        <SaleForm
          contacts={clientContacts.map((c) => ({
            id: c.id,
            displayName: c.displayName,
            defaultCurrency: c.defaultCurrency,
            defaultPaymentTerms: c.defaultPaymentTerms,
          }))}
          products={activeProducts}
          baseCurrency={session.org.defaultCurrency}
          defaultTaxRate={defaultTaxRate}
          today={today}
        />
      ) : (
        <InvoiceForm
          contacts={clientContacts}
          products={activeProducts}
          defaultCurrency={session.org.defaultCurrency}
          defaultTaxRate={defaultTaxRate}
          today={today}
        />
      )}
    </div>
  );
}
