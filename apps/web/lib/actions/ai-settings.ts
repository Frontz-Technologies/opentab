"use server";

import { runAction } from "@/lib/capabilities";

/** The API key is in the input and in no result, error or log line. */
export async function updateAiSettings(input: unknown) {
  return runAction("update_ai_settings", input);
}

export async function deleteApiKey() {
  return runAction("delete_ai_api_key", {});
}

export async function testAiConnection() {
  return runAction("test_ai_connection", {});
}

/** Reads no secret; limited to settings admins like the rest. */
export async function checkModelCapabilities(
  model: string,
  baseUrl?: string | null,
) {
  return runAction("check_model_capabilities", { model, baseUrl });
}
