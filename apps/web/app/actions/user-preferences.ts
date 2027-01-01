"use server";

import { runAction } from "@/lib/web-context";

export async function getUserPreferences() {
  return runAction("get_user_preferences", {});
}
