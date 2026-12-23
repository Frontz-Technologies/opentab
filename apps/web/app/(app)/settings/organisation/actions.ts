"use server";

import { formDataToObject, runAction } from "@/lib/capabilities";

export async function updateCompanySettings(formData: FormData) {
  return runAction("update_company_settings", formDataToObject(formData));
}

export async function updateTaxProfile(formData: FormData) {
  return runAction("update_tax_profile", formDataToObject(formData));
}
