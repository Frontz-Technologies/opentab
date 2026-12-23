"use server";

import { formDataToObject, runAction } from "@/lib/capabilities";

/** The form saves company details and tax settings together, in one step. */
export async function updateCompanySettings(formData: FormData) {
  return runAction("update_organisation_settings", formDataToObject(formData));
}
