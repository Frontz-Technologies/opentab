import { z } from "zod";
import { companyToday } from "@/lib/inbox";
import { eq } from "drizzle-orm";
import { organisations, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  updateCompanySettingsSchema,
  updateOrganisationSettingsSchema,
  START_YEAR_IN_FUTURE_MESSAGE,
} from "@/lib/entities";
import { mergedTaxSettings } from "@/lib/reports";
import { orgHasRecords } from "@/lib/books";
import { detectCountryFromTaxId } from "@/lib/utils";
import { type ExecutionContext, userOf } from "../core/context";
import { defineCapability } from "../core/define";
import { CapabilityError } from "../core/errors";

const VAT_STATUS_TO_REGISTERED = {
  auto: null,
  yes: true,
  no: false,
} as const;

/** "" clears a text column; a missing field leaves it alone. */
const orNull = (v: string | undefined) =>
  v === undefined ? undefined : v || null;

type CompanyFields = z.output<typeof updateCompanySettingsSchema>;
type OrganisationFields = z.output<typeof updateOrganisationSettingsSchema>;

/** The columns of the company details; a field left out stays out of `set`. */
function companyColumns(data: CompanyFields) {
  return {
    name: data.name,
    addressLine1: orNull(data.addressLine1),
    addressLine2: orNull(data.addressLine2),
    city: orNull(data.city),
    postalCode: orNull(data.postalCode),
    region: orNull(data.region),
    phone: orNull(data.phone),
    email: orNull(data.email),
  };
}

/** The columns of the currency, fiscal year, time zone and tax settings. */
function taxColumns(data: OrganisationFields) {
  // Absent fields leave the stored key alone; "unset" removes it.
  const patch: Record<string, string | number | boolean | null> = {};
  if (data.vatPeriod)
    patch.vatPeriod = data.vatPeriod === "unset" ? null : data.vatPeriod;
  if (data.entityType)
    patch.entityType = data.entityType === "unset" ? null : data.entityType;
  if (data.efkaCategory)
    patch.efkaCategory =
      data.efkaCategory === "unset" ? null : +data.efkaCategory;
  // `!== undefined`: null (an empty field) clears the stored year.
  if (data.businessStartYear !== undefined)
    patch.businessStartYear = data.businessStartYear;
  if (data.formedByConversionOrMerger)
    patch.formedByConversionOrMerger =
      data.formedByConversionOrMerger === "yes" ? true : null;

  // A tax id that names a country wins over the country field.
  const detected = data.taxId
    ? detectCountryFromTaxId(data.taxId, data.country)
    : null;
  return {
    defaultCurrency: data.defaultCurrency,
    timeZone: data.timeZone,
    fiscalYearStart: data.fiscalYearStart,
    taxId: orNull(data.taxId),
    taxAuthority: orNull(data.taxAuthority),
    countryCode: detected ?? data.country,
    vatRegistered: data.vatStatus && VAT_STATUS_TO_REGISTERED[data.vatStatus],
    // Merged in SQL, so a concurrent save of other keys survives.
    ...(Object.keys(patch).length > 0 && {
      taxSettings: mergedTaxSettings(patch),
    }),
  };
}

/** Writes the columns and the setup steps that the saved fields complete. */
async function save(
  db: Db,
  ctx: Pick<ExecutionContext, "principal" | "now">,
  columns: Record<string, unknown>,
  data: { name?: string; taxId?: string },
) {
  const orgId = ctx.principal.orgId;
  const [org] = await db
    .select({ steps: organisations.setupCompletedSteps })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new CapabilityError("not_found", "Organisation not found");
  const [user] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userOf(ctx)));

  const steps = new Set(org.steps ?? []);
  if (data.name && data.name !== `${user?.name}'s Company`) {
    steps.add("company_info");
  }
  if (data.taxId) steps.add("vat_number");

  await db
    .update(organisations)
    .set({
      ...columns,
      setupCompletedSteps: Array.from(steps),
      updatedAt: ctx.now(),
    })
    .where(eq(organisations.id, orgId));
  return { id: orgId };
}

/** The company currency cannot change once a record holds amounts in it. The row lock waits for records being written and blocks new ones until commit. */
async function assertCurrencyMayChange(
  db: Db,
  orgId: string,
  currency: string,
) {
  const [org] = await db
    .select({ currency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId))
    .for("update");
  if (!org || org.currency === currency) return;
  if (!(await orgHasRecords(db, orgId))) return;
  throw new CapabilityError(
    "invalid_input",
    "The company currency cannot change once the company has documents or expenses.",
    {
      issues: [{ path: "defaultCurrency", message: "company_currency_locked" }],
    },
  );
}

const updateCompanySettings = defineCapability({
  name: "update_company_settings",
  entity: "organisation",
  operation: "update",
  effect: "write",
  title: "Update company settings",
  description:
    "Changes the company name, address or contact details. Send only the fields to change. Currency, fiscal year and tax settings are not part of it.",
  input: updateCompanySettingsSchema,
  output: z.object({ id: z.uuid() }),
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web", "agent"],
  revalidate: () => ["/dashboard", "/settings/organisation"],
  handler: (ctx, data) => save(ctx.db, ctx, companyColumns(data), data),
});

const updateOrganisationSettings = defineCapability({
  name: "update_organisation_settings",
  entity: "organisation",
  operation: "act",
  action: "update_all_settings",
  target: "entity",
  effect: "write",
  title: "Update organisation settings",
  description:
    "Changes the company details, base currency, fiscal year, time zone and the tax settings (tax id, tax office, country, VAT status and period, tax profile) in one step. Send only the fields to change.",
  input: updateOrganisationSettingsSchema,
  output: z.object({ id: z.uuid() }),
  // Currency, fiscal year and tax settings are R3: never on the agent or MCP.
  risk: "R3",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => ["/dashboard", "/settings/organisation"],
  handler: async (ctx, data) => {
    if (data.defaultCurrency !== undefined)
      await assertCurrencyMayChange(
        ctx.db,
        ctx.principal.orgId,
        data.defaultCurrency,
      );
    if (data.businessStartYear) {
      const today = await companyToday(ctx.db, ctx.principal.orgId, ctx.now());
      if (data.businessStartYear > Number(today.slice(0, 4))) {
        throw new CapabilityError(
          "invalid_input",
          "The start year is in the future.",
          {
            issues: [
              {
                path: "businessStartYear",
                message: START_YEAR_IN_FUTURE_MESSAGE,
              },
            ],
          },
        );
      }
    }
    return save(
      ctx.db,
      ctx,
      { ...companyColumns(data), ...taxColumns(data) },
      data,
    );
  },
});

export const organisationArea = {
  entities: [],
  capabilities: [updateCompanySettings, updateOrganisationSettings],
};
