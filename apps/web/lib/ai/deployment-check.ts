import { createLogger } from "@/lib/logging";
import { nativeAddressFor } from "./presets";

const log = createLogger("ai-settings");

/**
 * A maker's host with another path runs as OpenAI-compatible and fails every
 * call, so warn at start-up. Never throws.
 */
export function checkDeploymentBaseUrl(
  baseUrl: string | undefined = process.env.AI_BASE_URL,
): void {
  const expected = baseUrl ? nativeAddressFor(baseUrl) : null;
  if (expected) {
    log.error("AI_BASE_URL has the wrong path for this provider", { expected });
  }
}
