"use server";

import { formDataToObject } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

export async function updateGeneralSettings(formData: FormData) {
  return runAction("update_user_preferences", formDataToObject(formData));
}
