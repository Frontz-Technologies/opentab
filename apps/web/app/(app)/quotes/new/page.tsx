import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { runAction } from "@/lib/web-context";
import { can } from "@/lib/permissions";
import { SaleForm } from "@/app/(app)/invoices/new/sale-form";

export default async function NewQuotePage() {
  const session = await getSession();
  if (!session) redirect("/login");
  // Someone who may only read does not make quotes.
  if (!can(session.role, "books.write")) redirect("/quotes");

  const t = await getTranslations("quotes");
  const options = await runAction("get_sale_form_options", {});
  if (!options.ok) throw new Error(options.error.message);

  return (
    <div className="p-6 space-y-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t("addQuote")}
      </h1>
      <SaleForm kind="quote" {...options.data} />
    </div>
  );
}
