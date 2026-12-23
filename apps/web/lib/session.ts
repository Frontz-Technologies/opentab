import { headers } from "next/headers";
import { auth } from "./auth-server";
import {
  orgMemberships,
  organisations,
  userPreferences,
} from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { inUser } from "./tenancy";
import { parseTaxSettings } from "./reports/tax/settings";
import type { OrgTaxSettings } from "./reports/tax/types";
import type { Role } from "@/lib/permissions";

const LOCALES = ["en", "el", "es"];

export type SessionContext = {
  user: { id: string; name: string; email: string; locale: string };
  org: {
    id: string;
    name: string;
    slug: string;
    countryCode: string | null;
    defaultCurrency: string;
    fiscalYearStart: number;
    taxId: string | null;
    taxAuthority: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    postalCode: string | null;
    region: string | null;
    phone: string | null;
    email: string | null;
    setupCompletedSteps: string[];
    isDemo: boolean;
    /** null = not set; reports detect it. */
    vatRegistered: boolean | null;
    /** How often the business files VAT; null = not set. */
    vatPeriod: "monthly" | "quarterly" | null;
    /** Stored tax profile keys; each is undefined when not set. */
    taxProfile: Pick<
      OrgTaxSettings,
      "entityType" | "efkaCategory" | "isFirstYear"
    >;
  };
  role: Role;
};

export async function getSession(): Promise<SessionContext | null> {
  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session?.user) return null;

  // One read-only scope for the user's own rows: the membership (which names
  // the organisation) and the organisation behind it. The language is a stored
  // preference, not a Better Auth user field.
  const found = await inUser(
    session.user.id,
    async (db) => {
      const [row] = await db
        .select({ membership: orgMemberships, locale: userPreferences.locale })
        .from(orgMemberships)
        .leftJoin(
          userPreferences,
          eq(userPreferences.userId, orgMemberships.userId),
        )
        .where(eq(orgMemberships.userId, session.user.id))
        .limit(1);
      if (!row) return null;
      const [org] = await db
        .select()
        .from(organisations)
        .where(eq(organisations.id, row.membership.orgId))
        .limit(1);
      return org ? { row, org } : null;
    },
    { readOnly: true },
  );
  if (!found) return null;
  const { row, org } = found;
  const { membership } = row;

  const taxSettings = parseTaxSettings(org.taxSettings);

  return {
    user: {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      locale: row.locale && LOCALES.includes(row.locale) ? row.locale : "en",
    },
    org: {
      id: org.id,
      name: org.name,
      slug: org.slug,
      countryCode: org.countryCode ?? null,
      defaultCurrency: org.defaultCurrency,
      fiscalYearStart: org.fiscalYearStart,
      taxId: org.taxId ?? null,
      taxAuthority: org.taxAuthority ?? null,
      addressLine1: org.addressLine1 ?? null,
      addressLine2: org.addressLine2 ?? null,
      city: org.city ?? null,
      postalCode: org.postalCode ?? null,
      region: org.region ?? null,
      phone: org.phone ?? null,
      email: org.email ?? null,
      setupCompletedSteps: (org.setupCompletedSteps as string[]) || [],
      isDemo: org.isDemo,
      vatRegistered: org.vatRegistered ?? null,
      vatPeriod: taxSettings.vatPeriod ?? null,
      taxProfile: {
        entityType: taxSettings.entityType,
        efkaCategory: taxSettings.efkaCategory,
        isFirstYear: taxSettings.isFirstYear,
      },
    },
    role: membership.role as Role,
  };
}
