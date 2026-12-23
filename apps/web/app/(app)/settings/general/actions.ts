"use server";

import { formDataToObject, runAction } from "@/lib/capabilities";

export async function updateGeneralSettings(formData: FormData) {
  return runAction("update_user_preferences", formDataToObject(formData));
}
