"use server";

import { runAction } from "@/lib/capabilities";

/** The API key is in the input and in no result, error or log line. */
export async function updateAiSettings(input: unknown) {
  return runAction("update_ai_settings", input);
}

export async function deleteApiKey() {
  return runAction("delete_ai_api_key", {});
}

/** Tests what the form shows, typed key included; the key is never saved here. */
export async function testAiConnection(input: unknown = {}) {
  return runAction("test_ai_connection", input);
}

/** Reads no secret; limited to settings admins like the rest. */
export async function checkModelCapabilities(
  model: string,
  baseUrl?: string | null,
) {
  return runAction("check_model_capabilities", { model, baseUrl });
}
