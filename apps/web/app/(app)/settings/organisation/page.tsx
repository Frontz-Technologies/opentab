import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { can } from "@/lib/permissions";
import { PageHeader } from "@/components/layout/page-header";
import { getCountryProvider } from "@/lib/country";
import { eq } from "drizzle-orm";
import { userPreferences } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { orgHasRecords } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";
import { CompanyForm } from "./company-form";
import { efkaOptions, taxProfileFormData } from "./tax-profile";

export default async function OrganisationSettingsPage() {
  const session = (await getSession())!;
  const t = await getTranslations("settings");
  const tNav = await getTranslations("nav");
  const tCommon = await getTranslations("common");
  const canManage = can(session.role, "settings.manage");
  const [prefs] = await db
    .select({ numberFormat: userPreferences.numberFormat })
    .from(userPreferences)
    .where(eq(userPreferences.userId, session.user.id));
  const currencyLocked =
    canManage &&
    (await inOrg(
      { orgId: session.org.id, userId: session.user.id },
      (scoped) => orgHasRecords(scoped, session.org.id),
      { readOnly: true },
    ));
  return (
    <>
      <PageHeader
        headingPrefix={tNav("settings")}
        heading={t("organisationHeading")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main>
        {!canManage ? (
          <p
            role="status"
            className="rounded-2xl bg-surface-container-low p-6 text-sm text-on-surface-variant"
          >
            {tCommon("noPermission")}
          </p>
        ) : (
          <CompanyForm
            currencyLocked={currencyLocked}
            efkaOptions={efkaOptions(
              getCountryProvider(session.org.countryCode),
              (level, amount) => t("efkaCategoryOption", { level, amount }),
              prefs?.numberFormat ?? "eu",
            )}
            initialData={{
              name: session.org.name,
              defaultCurrency: session.org.defaultCurrency,
              fiscalYearStart: session.org.fiscalYearStart,
              taxId: session.org.taxId ?? "",
              taxAuthority: session.org.taxAuthority ?? "",
              country: session.org.countryCode,
              timeZone: session.org.timeZone,
              addressLine1: session.org.addressLine1 ?? "",
              addressLine2: session.org.addressLine2 ?? "",
              city: session.org.city ?? "",
              postalCode: session.org.postalCode ?? "",
              region: session.org.region ?? "",
              phone: session.org.phone ?? "",
              email: session.org.email ?? "",
              vatPeriod: session.org.vatPeriod ?? "unset",
              ...taxProfileFormData(session.org.taxProfile),
              vatStatus:
                session.org.vatRegistered === null
                  ? "auto"
                  : session.org.vatRegistered
                    ? "yes"
                    : "no",
            }}
          />
        )}
      </main>
    </>
  );
}
