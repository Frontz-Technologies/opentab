import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { contacts, products } from "@opentab/db/schema";
import { eq, and, desc, inArray } from "drizzle-orm";
import { newLineVatRate } from "@/lib/country";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { can } from "@/lib/permissions";
import { inOrg } from "@/lib/tenancy";
import { QuoteForm } from "./quote-form";

export default async function NewQuotePage() {
  const session = await getSession();
  if (!session) redirect("/login");
  // Someone who may only read does not make quotes.
  if (!can(session.role, "books.write")) redirect("/quotes");

  const t = await getTranslations("quotes");
  const ctx = await contextForWeb();

  const { clientContacts, activeProducts } = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    async (db) => {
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
        .where(
          and(eq(products.orgId, session.org.id), eq(products.active, true)),
        )
        .orderBy(products.name);
      return { clientContacts, activeProducts };
    },
    { readOnly: true },
  );

  const defaultTaxRate = newLineVatRate(session.org);
  const today = todayFor(ctx);

  return (
    <div className="p-6 space-y-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t("addQuote")}
      </h1>
      <QuoteForm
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
    </div>
  );
}
