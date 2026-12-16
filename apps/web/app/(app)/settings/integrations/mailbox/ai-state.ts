import "server-only";
import { getAiSettings, getAiSettingsSecret, isFeatureEnabled } from "@/lib/ai";

export interface MailboxAiState {
  /** Mail files would be sent to the provider now. */
  on: boolean;
  /** Host that receives the files, or null when nothing is sent. */
  provider: string | null;
}

/** Where a call goes when no endpoint is set: the built-in OpenRouter one. */
const DEFAULT_PROVIDER_HOST = "openrouter.ai";

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/**
 * Whether mail files go to an AI provider, and which one, by the same rules
 * the reading job applies: the organisation's own "off" wins over a
 * deployment key, and a file is sent only when a key and an extraction model
 * are both set (`getAiSettingsSecret`, the job's own lookup). The key itself
 * is not used here.
 */
export async function getMailboxAiState(
  orgId: string,
): Promise<MailboxAiState> {
  const settings = await getAiSettings(orgId);
  const allowed =
    isFeatureEnabled("extraction") &&
    (!settings || (settings.enabled && settings.receiptExtractionEnabled));
  if (!allowed) return { on: false, provider: null };
  // A key that cannot be decrypted (the encryption key changed) reads as AI
  // off, so the page still opens and the mailbox can be disconnected.
  const secret = await getAiSettingsSecret(orgId, "extraction").catch(
    () => null,
  );
  if (!secret) return { on: false, provider: null };
  return {
    on: true,
    provider: hostOf(secret.baseUrl) ?? DEFAULT_PROVIDER_HOST,
  };
}
