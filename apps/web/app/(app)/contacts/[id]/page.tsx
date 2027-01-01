import { redirect, notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { getCountryProvider } from "@/lib/country";
import { readContact } from "@/lib/contacts";
import { inOrg } from "@/lib/tenancy";
import { ContactForm } from "../new/contact-form";

interface EditContactPageProps {
  params: Promise<{ id: string }>;
}

export default async function EditContactPage({
  params,
}: EditContactPageProps) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { id } = await params;

  const contact = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    (db) => readContact(db, session.org.id, id),
    { readOnly: true },
  );
  if (!contact) notFound();

  const t = await getTranslations("contacts");
  const provider = getCountryProvider(session.org.countryCode);

  return (
    <div className="p-6 max-w-2xl space-y-6">
      <h1 className="font-headline text-2xl font-bold text-on-surface">
        {t("editContact")}
      </h1>
      <ContactForm
        contact={contact}
        capabilities={provider.capabilities}
        taxOffices={provider.taxOffices}
        vatRates={provider.vatRates}
        orgCountryCode={session.org.countryCode}
      />
    </div>
  );
}
