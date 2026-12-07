import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { getCountryProvider } from "@/lib/country";
import { formatCurrencyCompact } from "@/lib/utils";
import { CompanyForm } from "./company-form";

export default async function OrganisationSettingsPage() {
  const session = (await getSession())!;
  const t = await getTranslations("settings");
  const tNav = await getTranslations("nav");
  const provider = getCountryProvider(session.org.countryCode);
  const categories = provider.capabilities.taxProjection
    ? provider.socialSecurity?.selfEmployed.categories
    : undefined;
  const { taxProfile } = session.org;

  return (
    <>
      <PageHeader
        headingPrefix={tNav("settings")}
        heading={t("organisationHeading")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main>
        <CompanyForm
          efkaOptions={
            categories?.map((c) => ({
              value: String(c.level),
              label: t("efkaCategoryOption", {
                level: c.level,
                amount: formatCurrencyCompact(c.monthly),
              }),
            })) ?? null
          }
          initialData={{
            name: session.org.name,
            defaultCurrency: session.org.defaultCurrency,
            fiscalYearStart: session.org.fiscalYearStart,
            taxId: session.org.taxId ?? "",
            taxAuthority: session.org.taxAuthority ?? "",
            country: session.org.countryCode ?? "",
            addressLine1: session.org.addressLine1 ?? "",
            addressLine2: session.org.addressLine2 ?? "",
            city: session.org.city ?? "",
            postalCode: session.org.postalCode ?? "",
            region: session.org.region ?? "",
            phone: session.org.phone ?? "",
            email: session.org.email ?? "",
            vatPeriod: session.org.vatPeriod ?? "unset",
            entityType: taxProfile.entityType ?? "unset",
            efkaCategory: String(taxProfile.efkaCategory ?? "unset"),
            firstYear:
              taxProfile.isFirstYear === undefined
                ? "unset"
                : taxProfile.isFirstYear
                  ? "yes"
                  : "no",
            vatStatus:
              session.org.vatRegistered === null
                ? "auto"
                : session.org.vatRegistered
                  ? "yes"
                  : "no",
          }}
        />
      </main>
    </>
  );
}
