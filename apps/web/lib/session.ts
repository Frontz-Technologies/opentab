import { cache } from "react";
import { headers } from "next/headers";
import { auth } from "./auth-server";
import {
  orgMemberships,
  organisations,
  userPreferences,
  users,
  type NumberFormat,
} from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { inUser } from "./tenancy";
import { parseTaxSettings } from "./reports/tax/settings";
import type { OrgTaxSettings } from "./reports/tax/types";
import type { MemberRole } from "@/lib/permissions";
import { isDemoAccountClosed } from "./demo";

const LOCALES = ["en", "el", "es"];

export type SessionContext = {
  user: {
    id: string;
    name: string;
    email: string;
    locale: string;
    /** The shared demo account (see `lib/permissions/demo-limits.ts`). */
    isDemo?: boolean;
    /** The user saved a language; otherwise `locale` is the default. */
    localeSaved?: boolean;
    /** Saved display formats; unset means the default. */
    numberFormat?: NumberFormat;
    dateFormat?: string;
    /** The saved time zone. */
    timeZone?: string;
  };
  org: {
    id: string;
    name: string;
    slug: string;
    countryCode: string;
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
      | "entityType"
      | "efkaCategory"
      | "businessStartYear"
      | "formedByConversionOrMerger"
    >;
  };
  role: MemberRole;
};

/**
 * The language of the user's preferences row. `localeSaved` means a row
 * exists; the shared demo user never has a saved language of its own.
 */
function userLanguage(stored: string | null, demo: boolean) {
  return {
    isDemo: demo,
    localeSaved: stored != null && !demo,
    locale: stored && LOCALES.includes(stored) ? stored : "en",
  };
}

/**
 * The signed-in user's session, read once per rendered request: React's
 * request cache shares it between the layout, the page and `authorize`, and a
 * new request never sees an older one. Outside a render (a route handler or a
 * server action) the cache does not apply, so a changed session (sign-out,
 * role change) is read afresh.
 */
export const getSession = cache(async (): Promise<SessionContext | null> => {
  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session?.user) return null;
  // The demo account works only while the demo is on: an old session ends.
  if (await isDemoAccountClosed(session.user)) return null;

  // One read-only statement in the user's own scope: the membership, the
  // organisation behind it and the language preference (a stored preference,
  // not a Better Auth user field).
  const row = await inUser(
    session.user.id,
    async (db) => {
      const [found] = await db
        .select({
          membership: orgMemberships,
          org: organisations,
          timeZone: users.timezone,
          locale: userPreferences.locale,
          numberFormat: userPreferences.numberFormat,
          dateFormat: userPreferences.dateFormat,
        })
        .from(orgMemberships)
        .innerJoin(organisations, eq(organisations.id, orgMemberships.orgId))
        .innerJoin(users, eq(users.id, orgMemberships.userId))
        .leftJoin(
          userPreferences,
          eq(userPreferences.userId, orgMemberships.userId),
        )
        .where(eq(orgMemberships.userId, session.user.id))
        .limit(1);
      return found ?? null;
    },
    { readOnly: true },
  );
  if (!row) return null;
  const { membership, org } = row;

  const taxSettings = parseTaxSettings(org.taxSettings);

  return {
    user: {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      ...userLanguage(row.locale, session.user.isDemo === true),
      numberFormat: row.numberFormat ?? undefined,
      dateFormat: row.dateFormat ?? undefined,
      timeZone: row.timeZone ?? undefined,
    },
    org: {
      id: org.id,
      name: org.name,
      slug: org.slug,
      countryCode: org.countryCode,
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
        businessStartYear: taxSettings.businessStartYear,
        formedByConversionOrMerger: taxSettings.formedByConversionOrMerger,
      },
    },
    role: membership.role as MemberRole,
  };
});
