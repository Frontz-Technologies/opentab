import { createLogger } from "@/lib/logging";
import { nativeAddressFor } from "./presets";

const log = createLogger("ai-settings");

/**
 * Start-up check of AI_BASE_URL: a maker's own host with another path would be
 * used as OpenAI-compatible and fail on every call (the address is refused at
 * use time). Logs the address the maker expects; never throws.
 */
export function checkDeploymentBaseUrl(
  baseUrl: string | undefined = process.env.AI_BASE_URL,
): void {
  const expected = baseUrl ? nativeAddressFor(baseUrl) : null;
  if (expected) {
    log.error("AI_BASE_URL has the wrong path for this provider", { expected });
  }
}
