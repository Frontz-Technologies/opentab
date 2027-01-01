"use server";

import { formDataToObject } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

export async function updateAppearanceSettings(formData: FormData) {
  return runAction("update_user_preferences", formDataToObject(formData));
}
