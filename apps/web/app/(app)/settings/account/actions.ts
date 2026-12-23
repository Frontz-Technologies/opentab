"use server";

import { formDataToObject, runAction } from "@/lib/capabilities";

export async function updateProfile(formData: FormData) {
  return runAction("update_profile", formDataToObject(formData));
}

export async function resetDemoAction() {
  return runAction("reset_demo_organisation", {});
}
