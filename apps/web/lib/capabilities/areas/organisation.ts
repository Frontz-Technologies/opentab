import { z } from "zod";
import { eq } from "drizzle-orm";
import { organisations, users } from "@opentab/db/schema";
import {
  updateCompanySettingsSchema,
  updateTaxProfileSchema,
} from "@/lib/entities";
import { mergedTaxSettings, taxSettingsSchema } from "@/lib/reports";
import { detectCountryFromTaxId } from "@/lib/utils";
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

const updateCompanySettings = defineCapability({
  name: "update_company_settings",
  entity: "organisation",
  operation: "update",
  effect: "write",
  title: "Update company settings",
  description:
    "Changes the company name, address, currency or contact details. Send only the fields to change.",
  input: updateCompanySettingsSchema,
  output: z.object({ id: z.uuid() }),
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web", "agent", "mcp"],
  revalidate: () => ["/dashboard", "/settings/organisation"],
  handler: async (ctx, data) => {
    const orgId = ctx.principal.orgId;
    const [org] = await ctx.db
      .select({ steps: organisations.setupCompletedSteps })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    if (!org) throw new CapabilityError("not_found", "Organisation not found");
    const [user] = await ctx.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, ctx.principal.userId));

    // A tax id that names a country wins over the country field.
    const detected = data.taxId ? detectCountryFromTaxId(data.taxId) : null;
    const countryCode =
      detected ??
      (data.country === undefined ? undefined : data.country || null);

    const steps = new Set(org.steps ?? []);
    if (data.name && data.name !== `${user?.name}'s Company`) {
      steps.add("company_info");
    }
    if (data.taxId) steps.add("vat_number");

    await ctx.db
      .update(organisations)
      .set({
        name: data.name,
        defaultCurrency: data.defaultCurrency,
        fiscalYearStart: data.fiscalYearStart,
        taxId: orNull(data.taxId),
        taxAuthority: orNull(data.taxAuthority),
        countryCode,
        addressLine1: orNull(data.addressLine1),
        addressLine2: orNull(data.addressLine2),
        city: orNull(data.city),
        postalCode: orNull(data.postalCode),
        region: orNull(data.region),
        phone: orNull(data.phone),
        email: orNull(data.email),
        setupCompletedSteps: Array.from(steps),
        updatedAt: ctx.now(),
      })
      .where(eq(organisations.id, orgId));
    return { id: orgId };
  },
});

const updateTaxProfile = defineCapability({
  name: "update_tax_profile",
  entity: "organisation",
  operation: "act",
  action: "update_tax_profile",
  target: "entity",
  effect: "write",
  title: "Update tax profile",
  description:
    "Changes the VAT status, VAT period and tax profile. Send only the fields to change.",
  input: updateTaxProfileSchema,
  output: z.object({ id: z.uuid() }),
  // Tax settings are R3: never on the agent or MCP.
  risk: "R3",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => ["/dashboard", "/settings/organisation"],
  handler: async (ctx, data) => {
    // Absent fields leave the stored key alone; "unset" removes it.
    const taxPatch: Record<string, string | number | boolean | null> = {};
    if (data.vatPeriod)
      taxPatch.vatPeriod = data.vatPeriod === "unset" ? null : data.vatPeriod;
    if (data.entityType)
      taxPatch.entityType =
        data.entityType === "unset" ? null : data.entityType;
    if (data.efkaCategory)
      taxPatch.efkaCategory =
        data.efkaCategory === "unset" ? null : +data.efkaCategory;
    if (data.firstYear)
      taxPatch.isFirstYear =
        data.firstYear === "unset" ? null : data.firstYear === "yes";

    await ctx.db
      .update(organisations)
      .set({
        vatRegistered:
          data.vatStatus && VAT_STATUS_TO_REGISTERED[data.vatStatus],
        // Merged in SQL, so a concurrent save of other keys survives.
        ...(Object.keys(taxPatch).length > 0 && {
          taxSettings: mergedTaxSettings(taxPatch),
        }),
        updatedAt: ctx.now(),
      })
      .where(eq(organisations.id, ctx.principal.orgId));
    return { id: ctx.principal.orgId };
  },
});

const updateTaxSettings = defineCapability({
  name: "update_tax_settings",
  entity: "organisation",
  operation: "act",
  action: "update_tax",
  target: "entity",
  effect: "write",
  title: "Update tax settings",
  description:
    "Changes the tax profile used for the tax projection. Send only the keys to change.",
  input: taxSettingsSchema,
  output: z.object({ id: z.uuid() }),
  // Tax settings are R3: never on the agent or MCP.
  risk: "R3",
  permission: "settings.manage",
  surfaces: ["web"],
  revalidate: () => ["/reports/tax-projection", "/settings/organisation"],
  handler: async (ctx, data) => {
    await ctx.db
      .update(organisations)
      .set({ taxSettings: mergedTaxSettings(data), updatedAt: ctx.now() })
      .where(eq(organisations.id, ctx.principal.orgId));
    return { id: ctx.principal.orgId };
  },
});

export const organisationArea = {
  entities: [],
  capabilities: [updateCompanySettings, updateTaxProfile, updateTaxSettings],
};
