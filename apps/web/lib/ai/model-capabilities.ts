import { catalogueEntry } from "./provider";
import { aiKindForUrl } from "./presets";

/** `unknown` never blocks: it means "not listed, try it". */
export type CapabilityFlag = "yes" | "no" | "unknown";

export type ModelCapabilities = {
  tools: CapabilityFlag;
  image: CapabilityFlag;
  file: CapabilityFlag;
};

const UNKNOWN: ModelCapabilities = {
  tools: "unknown",
  image: "unknown",
  file: "unknown",
};

function flag(value: unknown): CapabilityFlag {
  if (value === true) return "yes";
  if (value === false) return "no";
  return "unknown";
}

type CatalogueEntry = {
  endpoints?: Record<
    string,
    {
      operation?: string;
      capabilities?: {
        inputs?: { image?: unknown };
        tools?: { usage?: unknown };
      };
    }
  >;
};

// The makers' catalogues say nothing about PDF input, so `file` stays unknown.
function fromCatalogue(entry: unknown): ModelCapabilities {
  const endpoints = Object.values((entry as CatalogueEntry)?.endpoints ?? {});
  const caps = endpoints.find((e) => e.operation === "language")?.capabilities;
  if (!caps) return UNKNOWN;
  return {
    tools: flag(caps.tools?.usage),
    image: flag(caps.inputs?.image),
    file: "unknown",
  };
}

type OpenRouterModel = {
  id: string;
  architecture?: { input_modalities?: string[] };
  supported_parameters?: string[];
};

async function fromOpenRouter(
  model: string,
  signal?: AbortSignal,
): Promise<ModelCapabilities> {
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      next: { revalidate: 3600 },
      signal,
    });
    if (!res.ok) return UNKNOWN;
    const { data } = (await res.json()) as { data: OpenRouterModel[] };
    const found = data.find((m) => m.id === model);
    const modalities = found?.architecture?.input_modalities;
    if (!found || !modalities) return UNKNOWN;
    const has = (m: string): CapabilityFlag =>
      modalities.includes(m) ? "yes" : "no";
    return {
      tools: found.supported_parameters
        ? flag(found.supported_parameters.includes("tools"))
        : "unknown",
      image: has("image"),
      file: has("file"),
    };
  } catch (err) {
    // A caller's deadline is not "unknown model": let it end the call.
    if (signal?.aborted) throw err;
    return UNKNOWN;
  }
}

/**
 * What a model takes, from the maker's own catalogue (native kinds) or
 * OpenRouter's list. A model that the source does not list is `unknown`, never
 * `no`: a catalogue is older than the newest model. Test connection is the truth.
 */
export async function modelCapabilities(
  model: string,
  baseUrl?: string | null,
  signal?: AbortSignal,
): Promise<ModelCapabilities> {
  const kind = aiKindForUrl(baseUrl);
  if (kind === "openrouter") return fromOpenRouter(model, signal);
  if (kind === "compatible") return UNKNOWN;
  return fromCatalogue(catalogueEntry(kind, model));
}
