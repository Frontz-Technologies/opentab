"use server";

import { formDataToObject, runAction } from "@/lib/capabilities";
import type { taxSettingsSchema } from "@/lib/reports";
import type { z } from "zod";

export async function updateCompanySettings(formData: FormData) {
  return runAction("update_company_settings", formDataToObject(formData));
}

export async function updateTaxProfile(formData: FormData) {
  return runAction("update_tax_profile", formDataToObject(formData));
}

export async function updateOrgTaxSettings(
  settings: z.infer<typeof taxSettingsSchema>,
) {
  return runAction("update_tax_settings", settings);
}
