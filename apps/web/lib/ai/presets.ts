/**
 * Provider presets for the AI settings page. A preset only fills in the base
 * URL; `custom` has an empty one and lets the admin type their own. Keys are
 * `settingsAi` message keys.
 */
export const AI_PRESETS = [
  {
    id: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    labelKey: "presetOpenrouter",
    modelHintKey: "modelHintOpenrouter",
  },
  {
    id: "mistral",
    baseUrl: "https://api.mistral.ai/v1",
    labelKey: "presetMistral",
    modelHintKey: "modelHintMistral",
  },
  {
    id: "requesty-eu",
    baseUrl: "https://router.eu.requesty.ai/v1",
    labelKey: "presetRequestyEu",
    modelHintKey: "modelHintRequestyEu",
  },
  {
    id: "custom",
    baseUrl: "",
    labelKey: "presetCustom",
    modelHintKey: "modelHintCustom",
  },
] as const;

export type AiPreset = (typeof AI_PRESETS)[number];

/**
 * The preset for a stored base URL: no URL means the default (OpenRouter),
 * a known URL its preset, anything else `custom`.
 */
export function findPresetByUrl(url: string | null | undefined): AiPreset {
  const normalised = (url ?? "").replace(/\/+$/, "");
  if (!normalised) return AI_PRESETS[0];
  const match = AI_PRESETS.find(
    (p) => p.baseUrl !== "" && p.baseUrl === normalised,
  );
  return match ?? AI_PRESETS[AI_PRESETS.length - 1];
}
