import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { runAction } from "@/lib/web-context";
import { can } from "@/lib/permissions";
import { SaleForm } from "./sale-form";

export default async function NewInvoicePage() {
  const session = await getSession();
  if (!session) redirect("/login");
  // Someone who may only read does not make invoices.
  if (!can(session.role, "books.write")) redirect("/invoices");

  const t = await getTranslations("invoices");
  const options = await runAction("get_sale_form_options", {});
  if (!options.ok) throw new Error(options.error.message);

  return (
    <div className="p-6 space-y-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t("addInvoice")}
      </h1>
      <SaleForm kind="invoice" {...options.data} />
    </div>
  );
}
