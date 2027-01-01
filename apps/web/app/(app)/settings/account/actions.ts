"use server";

import { formDataToObject } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

export async function updateProfile(formData: FormData) {
  return runAction("update_profile", formDataToObject(formData));
}

export async function resetDemoAction() {
  return runAction("reset_demo_organisation", {});
}
