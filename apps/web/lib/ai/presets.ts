/**
 * Provider presets for the AI settings page. Keys are `settingsAi` message
 * keys; `custom` leaves baseUrl empty. `kind` picks the SDK package: only an
 * exact preset address is native, everything else is `compatible`.
 */
export type AiKind =
  "openrouter" | "openai" | "anthropic" | "google" | "compatible";

export const AI_PRESETS = [
  {
    id: "openrouter",
    kind: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    labelKey: "presetOpenrouter",
    modelHintKey: "modelHintOpenrouter",
  },
  {
    id: "anthropic",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    labelKey: "presetAnthropic",
    modelHintKey: "modelHintAnthropic",
  },
  {
    id: "openai",
    kind: "openai",
    baseUrl: "https://api.openai.com/v1",
    labelKey: "presetOpenai",
    modelHintKey: "modelHintOpenai",
  },
  {
    id: "openai-eu",
    kind: "openai",
    baseUrl: "https://eu.api.openai.com/v1",
    labelKey: "presetOpenaiEu",
    modelHintKey: "modelHintOpenai",
  },
  {
    id: "google",
    kind: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    labelKey: "presetGoogle",
    modelHintKey: "modelHintGoogle",
  },
  {
    id: "mistral",
    kind: "compatible",
    baseUrl: "https://api.mistral.ai/v1",
    labelKey: "presetMistral",
    modelHintKey: "modelHintMistral",
  },
  {
    id: "requesty-eu",
    kind: "compatible",
    baseUrl: "https://router.eu.requesty.ai/v1",
    labelKey: "presetRequestyEu",
    modelHintKey: "modelHintRequestyEu",
  },
  {
    id: "custom",
    kind: "compatible",
    baseUrl: "",
    labelKey: "presetCustom",
    modelHintKey: "modelHintCustom",
  },
] as const;

export type AiPreset = (typeof AI_PRESETS)[number];

function normalise(url: string | null | undefined): string {
  return (url ?? "").replace(/\/+$/, "");
}

/**
 * The preset for a stored base URL: no URL means the default (OpenRouter),
 * a known URL its preset, anything else `custom`.
 */
export function findPresetByUrl(url: string | null | undefined): AiPreset {
  const normalised = normalise(url);
  if (!normalised) return AI_PRESETS[0];
  const match = AI_PRESETS.find(
    (p) => p.baseUrl !== "" && p.baseUrl === normalised,
  );
  return match ?? AI_PRESETS[AI_PRESETS.length - 1];
}

// Any host under api.openai.com is another region of the same maker; as
// `compatible` it would follow the storage setting of that OpenAI project.
const OPENAI_HOST = /(^|\.)api\.openai\.com$/;
const OPENAI_REGION_PATH = "/v1";
// A path that the maker documents as OpenAI-compatible stays `compatible`.
const COMPATIBLE_PATHS: Record<string, string> = {
  "generativelanguage.googleapis.com": "/v1beta/openai",
};

function parse(url: string): { host: string; path: string } | null {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname.toLowerCase(),
      path: normalise(parsed.pathname),
    };
  } catch {
    return null;
  }
}

/** The SDK package a stored base URL needs. No URL is the default, OpenRouter. */
export function aiKindForUrl(url: string | null | undefined): AiKind {
  const normalised = normalise(url);
  if (!normalised) return "openrouter";
  const exact = AI_PRESETS.find(
    (p) => p.baseUrl !== "" && p.baseUrl === normalised,
  );
  if (exact) return exact.kind;
  const parsed = parse(normalised);
  if (
    parsed &&
    OPENAI_HOST.test(parsed.host) &&
    parsed.path === OPENAI_REGION_PATH
  ) {
    return "openai";
  }
  return "compatible";
}

/**
 * The right address when `url` is a native maker's host with another path
 * (for example `https://api.anthropic.com` without `/v1`): it would silently
 * become `compatible` and fail. Null when the URL is fine.
 */
export function nativeAddressFor(url: string): string | null {
  const parsed = parse(normalise(url));
  if (!parsed) return null;
  if (aiKindForUrl(url) !== "compatible") return null;
  const compatiblePath = COMPATIBLE_PATHS[parsed.host];
  if (compatiblePath && parsed.path.startsWith(compatiblePath)) return null;
  if (OPENAI_HOST.test(parsed.host)) {
    return `https://${parsed.host}${OPENAI_REGION_PATH}`;
  }
  const native = AI_PRESETS.find(
    (p) => p.kind !== "compatible" && parse(p.baseUrl)?.host === parsed.host,
  );
  return native?.baseUrl ?? null;
}
