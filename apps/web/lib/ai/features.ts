export type AiFeature = "chat" | "extraction";

// Chat uses NEXT_PUBLIC_* so a single env var gates BOTH the client FAB
// (visibility) and the server route (404). One source of truth — no risk
// of "button shows but API 404s" when one is set and the other isn't.
const ENV_FLAG: Record<AiFeature, string> = {
  chat: "NEXT_PUBLIC_FEATURE_AI_CHAT",
  extraction: "FEATURE_AI_EXTRACTION",
};

const ENV_MODEL: Record<AiFeature, string> = {
  chat: "AI_MODEL_CHAT",
  extraction: "AI_MODEL_EXTRACTION",
};

// Deployment-level API key. `AI_API_KEY` is the provider-neutral name;
// `OPENROUTER_API_KEY` is still read so existing deployments keep working.
export function getEnvAiApiKey(): string | undefined {
  return process.env.AI_API_KEY || process.env.OPENROUTER_API_KEY || undefined;
}

// Deployment-level base URL override. Unset means "use the org value, or the
// default provider".
export function getEnvAiBaseUrl(): string | undefined {
  return process.env.AI_BASE_URL || undefined;
}

export function isFeatureEnabled(feature: AiFeature): boolean {
  return process.env[ENV_FLAG[feature]] === "on";
}

// Returns null when the env is unset. Callers fall through to the
// per-org DB-stored model (`getAiSettingsSecret(orgId, feature)`); if
// neither is configured, the feature is just off — no surprise default.
export function getFeatureModel(feature: AiFeature): string | null {
  return process.env[ENV_MODEL[feature]] ?? null;
}
