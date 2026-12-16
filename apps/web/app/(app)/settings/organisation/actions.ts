"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/session";
import { organisations } from "@opentab/db";
import { eq } from "drizzle-orm";
import { detectCountryFromTaxId } from "@/lib/utils";
import { db } from "@/lib/db";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
import { z } from "zod";
import { mergedTaxSettings, taxSettingsSchema } from "@/lib/reports";

const companySettingsSchema = z.object({
  name: z.string().min(1).max(255),
  defaultCurrency: z.enum(
    SUPPORTED_CURRENCY_CODES as unknown as [string, ...string[]],
  ),
  fiscalYearStart: z.coerce.number().int().min(1).max(12),
  taxId: z.string().max(50).optional().default(""),
  taxAuthority: z.string().max(255).optional().default(""),
  country: z.string().max(2).optional().default(""),
  addressLine1: z.string().max(255).optional().default(""),
  addressLine2: z.string().max(255).optional().default(""),
  city: z.string().max(100).optional().default(""),
  postalCode: z.string().max(20).optional().default(""),
  region: z.string().max(100).optional().default(""),
  phone: z.string().max(50).optional().default(""),
  email: z.string().email().max(255).optional().or(z.literal("")),
  vatStatus: z.enum(["auto", "yes", "no"]).optional(),
  vatPeriod: z.enum(["unset", "monthly", "quarterly"]).optional(),
  entityType: z
    .enum(["unset", "freelancer", "oe", "ee", "ike", "epe", "ae"])
    .optional(),
  efkaCategory: z.enum(["unset", "1", "2", "3", "4", "5", "6"]).optional(),
  firstYear: z.enum(["unset", "yes", "no"]).optional(),
});

const VAT_STATUS_TO_REGISTERED = {
  auto: null,
  yes: true,
  no: false,
} as const;

export async function updateCompanySettings(formData: FormData) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  if (session.role !== "owner" && session.role !== "admin") {
    throw new Error("Forbidden");
  }

  const parsed = companySettingsSchema.safeParse({
    name: formData.get("name"),
    defaultCurrency: formData.get("defaultCurrency"),
    fiscalYearStart: formData.get("fiscalYearStart"),
    taxId: formData.get("taxId"),
    taxAuthority: formData.get("taxAuthority"),
    country: formData.get("country"),
    addressLine1: formData.get("addressLine1"),
    addressLine2: formData.get("addressLine2"),
    city: formData.get("city"),
    postalCode: formData.get("postalCode"),
    region: formData.get("region"),
    phone: formData.get("phone"),
    email: formData.get("email"),
    vatStatus: formData.get("vatStatus") ?? undefined,
    vatPeriod: formData.get("vatPeriod") ?? undefined,
    entityType: formData.get("entityType") ?? undefined,
    efkaCategory: formData.get("efkaCategory") ?? undefined,
    firstYear: formData.get("firstYear") ?? undefined,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const {
    name,
    defaultCurrency,
    fiscalYearStart,
    taxId,
    taxAuthority,
    country: countryManual,
    addressLine1,
    addressLine2,
    city,
    postalCode,
    region,
    phone,
    email,
    vatStatus,
    vatPeriod,
    entityType,
    efkaCategory,
    firstYear,
  } = parsed.data;

  // Absent fields leave the stored key alone; "unset" removes it.
  const taxPatch: Record<string, string | number | boolean | null> = {};
  if (vatPeriod) taxPatch.vatPeriod = vatPeriod === "unset" ? null : vatPeriod;
  if (entityType)
    taxPatch.entityType = entityType === "unset" ? null : entityType;
  if (efkaCategory)
    taxPatch.efkaCategory = efkaCategory === "unset" ? null : +efkaCategory;
  if (firstYear)
    taxPatch.isFirstYear = firstYear === "unset" ? null : firstYear === "yes";

  const detectedCountry = taxId ? detectCountryFromTaxId(taxId) : null;
  const countryCode = detectedCountry || countryManual || null;

  const existingSteps = session.org.setupCompletedSteps || [];
  const newSteps = new Set(existingSteps);
  if (name && name !== `${session.user.name}'s Company`) {
    newSteps.add("company_info");
  }
  if (taxId) {
    newSteps.add("vat_number");
  }
  const completedSteps = Array.from(newSteps);

  await db
    .update(organisations)
    .set({
      name,
      defaultCurrency,
      fiscalYearStart,
      taxId: taxId || null,
      taxAuthority: taxAuthority || null,
      countryCode,
      addressLine1: addressLine1 || null,
      addressLine2: addressLine2 || null,
      city: city || null,
      postalCode: postalCode || null,
      region: region || null,
      phone: phone || null,
      email: email || null,
      // Absent field leaves the stored setting alone.
      ...(vatStatus && { vatRegistered: VAT_STATUS_TO_REGISTERED[vatStatus] }),
      // Merged in SQL, so the other stored keys stay even if another save
      // changes them at the same moment. Two saves of the same key still end
      // with the last one.
      ...(Object.keys(taxPatch).length > 0 && {
        taxSettings: mergedTaxSettings(taxPatch),
      }),
      setupCompletedSteps: completedSteps,
      updatedAt: new Date(),
    })
    .where(eq(organisations.id, session.org.id));

  revalidatePath("/dashboard");
  revalidatePath("/settings/organisation");
  return { success: true };
}

export async function updateOrgTaxSettings(
  settings: z.infer<typeof taxSettingsSchema>,
) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (session.role !== "owner" && session.role !== "admin") {
    throw new Error("Forbidden");
  }

  const parsed = taxSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  await db
    .update(organisations)
    .set({
      taxSettings: mergedTaxSettings(parsed.data),
      updatedAt: new Date(),
    })
    .where(eq(organisations.id, session.org.id));

  revalidatePath("/reports/tax-projection");
  revalidatePath("/settings/organisation");
  return { success: true };
}
