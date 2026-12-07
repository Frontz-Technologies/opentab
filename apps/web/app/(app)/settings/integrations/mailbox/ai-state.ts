import "server-only";
import {
  getAiSettings,
  getEnvAiApiKey,
  getEnvAiBaseUrl,
  isFeatureEnabled,
} from "@/lib/ai";

export interface MailboxAiState {
  /** Mail files would be sent to the provider now. */
  on: boolean;
  /** Host of the provider, or null for the default one. */
  provider: string | null;
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/**
 * Whether mail files go to an AI provider, by the same rules the reading job
 * applies: the organisation's own "off" wins over a deployment key.
 */
export async function getMailboxAiState(
  orgId: string,
): Promise<MailboxAiState> {
  const settings = await getAiSettings(orgId);
  const envKey = Boolean(getEnvAiApiKey());
  const envUrl = getEnvAiBaseUrl() ?? null;
  const allowed =
    isFeatureEnabled("extraction") &&
    (!settings || (settings.enabled && settings.receiptExtractionEnabled));
  const hasKey = envKey || Boolean(settings?.hasApiKey);
  // A deployment key or URL fixes the endpoint; the stored URL is not used.
  const url = envUrl ?? (envKey ? null : (settings?.baseUrl ?? null));
  return { on: allowed && hasKey, provider: hostOf(url) };
}
