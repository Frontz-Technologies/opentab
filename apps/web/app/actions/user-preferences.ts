"use server";

import { runAction } from "@/lib/capabilities";

export async function getUserPreferences() {
  return runAction("get_user_preferences", {});
}
