import { generateObject, NoObjectGeneratedError } from "ai";
import { z } from "zod";
import { isFeatureEnabled } from "@/lib/ai";
import { createAiProvider, type AiUsageContext } from "@/lib/ai/provider";
import { findAiLimitError } from "@/lib/ai-usage";
import { createLogger } from "@/lib/logging";

const log = createLogger("import:ai-match");

const AUTO_APPLY_THRESHOLD = 0.85;
const SUGGESTION_THRESHOLD = 0.5;
// Cap LLM input at 25 headers: 50+ columns make the structured-output JSON fail
// schema validation.
const MAX_UNMAPPED_HEADERS_TO_LLM = 25;

export interface AiSuggestion {
  ourField: string;
  theirHeader: string;
  confidence: number;
  reason?: string;
  autoApply: boolean;
}

export interface AiMatchInput {
  usage: AiUsageContext;
  apiKey: string;
  baseUrl?: string;
  model: string;
  entityKey: string;
  fields: {
    name: string;
    required: boolean;
    hint?: string;
    confirmOnly?: boolean;
  }[];
  unmappedHeaders: string[];
  // Client pre-trims to <=3 samples per header, each <=32 chars, to keep the
  // Server Action payload small.
  samplesByHeader: Record<string, string[]>;
}

const matchSchema = z.object({
  matches: z.array(
    z.object({
      ourField: z.string(),
      theirHeader: z.string(),
      confidence: z.number().min(0).max(1),
      // Strict structured output (the default for OpenAI) needs every field
      // listed as required, so "no reason" is null, not a missing key.
      // No length here: one long reason would fail the whole answer.
      reason: z.string().nullable(),
    }),
  ),
});

export { buildSamplesByHeader } from "./samples";

function describeFailure(err: unknown) {
  const e = err as { name?: unknown; statusCode?: unknown; code?: unknown };
  return {
    errorName: err instanceof Error ? err.name : "unknown",
    status: typeof e?.statusCode === "number" ? e.statusCode : undefined,
    code: typeof e?.code === "string" ? e.code : undefined,
  };
}

// Caller resolves apiKey and model via getAiSettingsSecret(orgId, "extraction")
// so env override and per-org DB fallback share one path.
export async function getAiColumnMatches(
  input: AiMatchInput,
): Promise<AiSuggestion[]> {
  if (!isFeatureEnabled("extraction")) return [];
  if (input.unmappedHeaders.length === 0) return [];

  // Keep the leftmost N headers: they are the most likely to carry the primary
  // identifiers. The rest stay null for manual mapping.
  const truncated =
    input.unmappedHeaders.length > MAX_UNMAPPED_HEADERS_TO_LLM
      ? input.unmappedHeaders.slice(0, MAX_UNMAPPED_HEADERS_TO_LLM)
      : input.unmappedHeaders;

  const fieldNames = new Set(input.fields.map((f) => f.name));
  const confirmOnly = new Set(
    input.fields.filter((f) => f.confirmOnly).map((f) => f.name),
  );
  const unmappedSet = new Set(truncated);

  const promptObject = {
    entity: input.entityKey,
    instruction:
      "Match each unmappedHeader to the best ourField name. Confidence 0-1. " +
      "Use the sample values to disambiguate similar field names. " +
      "Read each field's hint: do not match a column the hint rules out.",
    ourFields: input.fields.map(({ name, required, hint }) => ({
      name,
      required,
      hint,
    })),
    theirColumns: truncated.map((header) => ({
      header,
      samples: input.samplesByHeader[header] ?? [],
    })),
  };

  try {
    const provider = createAiProvider(
      input.apiKey,
      input.model,
      input.baseUrl,
      input.usage,
    );
    const { object } = await generateObject({
      model: provider,
      schema: matchSchema,
      prompt: JSON.stringify(promptObject),
    });

    return object.matches
      .filter(
        (m) =>
          fieldNames.has(m.ourField) &&
          unmappedSet.has(m.theirHeader) &&
          m.confidence >= SUGGESTION_THRESHOLD,
      )
      .map((m) => ({
        ourField: m.ourField,
        theirHeader: m.theirHeader,
        confidence: m.confidence,
        reason: m.reason?.slice(0, 80),
        autoApply:
          m.confidence >= AUTO_APPLY_THRESHOLD && !confirmOnly.has(m.ourField),
      }));
  } catch (err) {
    if (findAiLimitError(err)) throw err;
    // Separates LLM schema-shape mismatch from transport failures (timeout,
    // rate limit, network).
    // Only the error's name, status and code are logged: its message and body
    // can hold the provider's text, the key or the customer's rows.
    const { errorName, status, code } = describeFailure(err);
    log.error(
      NoObjectGeneratedError.isInstance(err)
        ? "ai column-match: schema validation failed"
        : "ai column-match failed",
      {
        entity: input.entityKey,
        unmappedCount: truncated.length,
        truncatedFromTotal: input.unmappedHeaders.length,
        errorName,
        status,
        code,
      },
    );
    return [];
  }
}
