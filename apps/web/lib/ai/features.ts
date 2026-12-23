export type AiFeature = "chat" | "extraction";

// FEATURE_AI_CHAT is a runtime setting. The layout reads it on the server and
// passes it to the client FAB, so the button and the route use one reader.
const ENV_FLAG: Record<AiFeature, string> = {
  chat: "FEATURE_AI_CHAT",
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

// Models the deployment key serves; empty when there is no deployment key.
export function getDeploymentAiModels(): string[] {
  if (!getEnvAiApiKey()) return [];
  return (["chat", "extraction"] as const)
    .map((f) => getFeatureModel(f))
    .filter((m): m is string => !!m);
}

export function isFeatureEnabled(feature: AiFeature): boolean {
  return process.env[ENV_FLAG[feature]] === "on";
}

// Returns null when unset; callers fall back to the per-org DB model. If
// neither is set, the feature stays off.
export function getFeatureModel(feature: AiFeature): string | null {
  return process.env[ENV_MODEL[feature]] ?? null;
}
