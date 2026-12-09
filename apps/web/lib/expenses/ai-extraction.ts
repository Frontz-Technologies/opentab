import { generateObject, NoObjectGeneratedError, generateText } from "ai";
import { z } from "zod";
import { createAiProvider } from "@/lib/ai/provider";
import {
  getModelCapabilities,
  type ModelCapabilities,
} from "@/lib/ai/settings";
import { createLogger } from "@/lib/logging";
import { normalizeMoneyString } from "@/lib/validation/money";
import { isFeatureEnabled } from "../ai/features";

// Re-export for any external callers that imported this from
// lib/expenses/ai-extraction (canonical home is lib/validation/money).
export { normalizeMoneyString };

const log = createLogger("ai-extraction");

const loggedSchemaKeys = new Set<string>();

// Dump the JSON-Schema form of the extraction schema once per
// category-code set per process — diagnostic. We need to inspect what
// the provider's structured-output layer actually sees: the Zod →
// JSON-Schema conversion can silently produce shapes (oneOf, nullable
// expansions, enum constraints) that a given model rejects.
function logSchemaOnce(categoryCodes: readonly string[]): void {
  const key = [...categoryCodes].sort().join(",");
  if (loggedSchemaKeys.has(key)) return;
  loggedSchemaKeys.add(key);
  try {
    const schema = buildExtractionSchema(categoryCodes);
    const jsonSchema = (
      z as unknown as { toJSONSchema: (s: unknown) => unknown }
    ).toJSONSchema(schema);
    log.info("extraction JSON schema", {
      categoryCount: categoryCodes.length,
      jsonSchema,
    });
  } catch (err) {
    log.warn("schema dump skipped", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface ExtractedLineItem {
  name: string;
  quantity: string;
  unitPrice: string;
  taxRate: string | null;
}

export interface ExtractedExpenseData {
  vendorName: string | null;
  vendorVat: string | null;
  date: string | null;
  totalAmount: string | null;
  currency: string | null;
  description: string | null;
  categoryCode: string | null;
  /** The number printed on the document, if any. */
  documentNumber: string | null;
  documentType: ExtractedDocumentType | null;
  lineItems: ExtractedLineItem[];
}

export const EXTRACTED_DOCUMENT_TYPES = [
  "invoice",
  "receipt",
  "credit_note",
  "other",
] as const;
export type ExtractedDocumentType = (typeof EXTRACTED_DOCUMENT_TYPES)[number];

/** A model may write "Credit Note" or "credit-note"; anything unknown is null. */
function normalizeDocumentType(v: unknown): ExtractedDocumentType | null {
  if (typeof v !== "string") return null;
  const key = v
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return (EXTRACTED_DOCUMENT_TYPES as readonly string[]).includes(key)
    ? (key as ExtractedDocumentType)
    : null;
}

export interface CategoryHint {
  code: string;
  name: string;
}

/**
 * Build the extraction schema.
 *
 * IMPORTANT: Zod v4's `z.toJSONSchema()` (which the AI SDK invokes under
 * the hood when `generateObject({ schema })` is called) cannot represent
 * `.transform()` — it throws "Transforms cannot be represented in JSON
 * Schema". Keep this schema pure data-shape: scalar types, unions,
 * arrays, enums, nullable. All coercion (e.g. number → string) happens
 * post-parse in `normalizeExtractedData`.
 */
const scalar = z.union([z.string(), z.number(), z.null()]);

export function buildExtractionSchema(categoryCodes: readonly string[]) {
  const categoryField =
    categoryCodes.length > 0
      ? z
          .enum(categoryCodes as unknown as [string, ...string[]])
          .nullable()
          .optional()
      : z.null().optional();

  return z.object({
    vendorName: scalar.optional(),
    vendorVat: scalar.optional(),
    date: scalar.optional(),
    totalAmount: scalar.optional(),
    currency: scalar.optional(),
    description: scalar.optional(),
    categoryCode: categoryField,
    documentNumber: scalar.optional(),
    documentType: scalar.optional(),
    lineItems: z
      .array(
        z.object({
          name: scalar.optional(),
          quantity: scalar.optional(),
          unitPrice: scalar.optional(),
          taxRate: scalar.optional(),
        }),
      )
      .optional(),
  });
}

function coerceStringOrNull(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return null;
}

function coerceString(v: unknown, fallback: string): string {
  if (v == null) return fallback;
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return fallback;
}

/** Post-parse normalization — the Zod schema deliberately keeps raw
 * shape (union of string|number|null); this function turns it into the
 * tidy string-or-null form consumers expect. */
export function normalizeExtractedData(raw: {
  vendorName?: string | number | null;
  vendorVat?: string | number | null;
  date?: string | number | null;
  totalAmount?: string | number | null;
  currency?: string | number | null;
  description?: string | number | null;
  categoryCode?: string | null;
  documentNumber?: string | number | null;
  documentType?: string | number | null;
  lineItems?: {
    name?: string | number | null;
    quantity?: string | number | null;
    unitPrice?: string | number | null;
    taxRate?: string | number | null;
  }[];
}): ExtractedExpenseData {
  return {
    vendorName: coerceStringOrNull(raw.vendorName),
    vendorVat: coerceStringOrNull(raw.vendorVat),
    date: coerceStringOrNull(raw.date),
    totalAmount: coerceStringOrNull(raw.totalAmount),
    currency: coerceStringOrNull(raw.currency),
    description: coerceStringOrNull(raw.description),
    categoryCode: raw.categoryCode ?? null,
    documentNumber: coerceStringOrNull(raw.documentNumber),
    documentType: normalizeDocumentType(raw.documentType),
    lineItems: (raw.lineItems ?? []).map((li) => ({
      name: coerceString(li.name, ""),
      quantity: normalizeMoneyString(li.quantity, "1", 4),
      unitPrice: normalizeMoneyString(li.unitPrice, "0", 2),
      taxRate: normalizeMoneyString(li.taxRate, "", 2) || null,
    })),
  };
}

/**
 * Check if the model can process the given file type.
 * Returns the best content strategy or null if unsupported.
 */
export function getExtractionStrategy(
  mimeType: string,
  capabilities: ModelCapabilities,
): "file" | "image" | null {
  const isPdf = mimeType === "application/pdf";
  const isImage = mimeType.startsWith("image/");

  if (isPdf) {
    if (capabilities.file) return "file";
    if (capabilities.image) return "image";
    return null;
  }

  if (isImage) {
    if (capabilities.image) return "image";
    return null;
  }

  return null;
}

/**
 * Prepare content blocks for the AI message based on the extraction strategy.
 * In the AI SDK, file/image parts use `mediaType`, not `mimeType`.
 */
function buildContentBlocks(
  buffer: Buffer,
  mimeType: string,
  strategy: "file" | "image",
  prompt: string,
) {
  const base64 = buffer.toString("base64");

  if (strategy === "file") {
    return [
      { type: "text", text: prompt },
      { type: "file", data: base64, mediaType: mimeType },
    ];
  }

  return [
    { type: "text", text: prompt },
    { type: "image", image: base64, mediaType: mimeType },
  ];
}

function buildExtractionPrompt(categories: readonly CategoryHint[]): string {
  const categoryBlock =
    categories.length > 0
      ? `\n\nPick the best-matching categoryCode from this list (use its code, not its display name); use null if no category clearly fits:\n${categories
          .map((c) => `- ${c.code}: ${c.name}`)
          .join("\n")}`
      : "\n\nSet categoryCode to null (no categories available).";

  return `Extract structured data from this receipt/invoice as JSON.
Use null for any field you cannot confidently read.

Required JSON format:
{
  "vendorName": "string or null",
  "vendorVat": "string or null",
  "date": "YYYY-MM-DD or null",
  "totalAmount": "number or string or null",
  "currency": "3-letter ISO code or null",
  "description": "string or null",
  "categoryCode": "string code from the list below, or null",
  "documentNumber": "the invoice or receipt number as printed, or null",
  "documentType": "invoice, receipt, credit_note or other (not a bill or receipt at all), or null",
  "lineItems": [{"name": "string", "quantity": "number", "unitPrice": "number", "taxRate": "number or null"}]
}${categoryBlock}

Numeric fields (totalAmount, quantity, unitPrice, taxRate) must be plain
decimals: period as the decimal separator, no currency symbols, no thousand
separators. Round unitPrice, taxRate, and totalAmount to at most 2 decimals;
quantity to at most 4 decimals. Examples: 3.99 not "3,99" or "3.99 €";
0.99 not "0.9975"; 24 not "24%"; 1 not "1.00 pcs". taxRate is the VAT
percentage (e.g. 24, 13, 6, 0), not the VAT amount.
Use 0 only when the document shows that no VAT was charged (for example,
explicit 0% VAT, a VAT exemption, or reverse charge without VAT charged).
Otherwise, use null if you cannot determine the VAT percentage.

Return ONLY valid JSON.`;
}

/** Thrown when `beforeSend` says the file may not leave after all. */
export class ExtractionDeclined extends Error {
  constructor() {
    super("extraction_declined");
    this.name = "ExtractionDeclined";
  }
}

/**
 * `beforeSend` runs right before each call that carries the file to the
 * model. When it returns false nothing is sent and `ExtractionDeclined` is
 * thrown: that is a decision, not a failure, so it is neither logged nor
 * turned into `null`.
 */
export async function extractReceiptData(
  buffer: Buffer,
  mimeType: string,
  apiKey: string,
  model: string,
  categories: readonly CategoryHint[] = [],
  baseUrl?: string,
  beforeSend?: () => Promise<boolean>,
): Promise<ExtractedExpenseData | null> {
  const maySend = async () => {
    if (beforeSend && !(await beforeSend())) throw new ExtractionDeclined();
  };
  if (!isFeatureEnabled("extraction")) {
    throw new Error(
      "AI extraction is disabled. Set FEATURE_AI_EXTRACTION=on to enable.",
    );
  }
  try {
    const capTimer = log.time("capability-check");
    const capabilities = await getModelCapabilities(model, baseUrl);
    capTimer("capabilities resolved", {
      model,
      text: capabilities.text,
      image: capabilities.image,
      file: capabilities.file,
    });

    const strategy = getExtractionStrategy(mimeType, capabilities);
    log.info("extraction strategy selected", { model, mimeType, strategy });

    if (!strategy) {
      log.warn("model does not support this file type", {
        model,
        mimeType,
        capabilities,
      });
      return null;
    }

    const categoryCodes = categories.map((c) => c.code);
    const extractionSchema = buildExtractionSchema(categoryCodes);
    logSchemaOnce(categoryCodes);
    const prompt = buildExtractionPrompt(categories);
    const content = buildContentBlocks(buffer, mimeType, strategy, prompt);
    const provider = createAiProvider(apiKey, model, baseUrl);
    const messages = [{ role: "user" as const, content: content as any }];

    const aiTimer = log.time("ai-api-call");
    try {
      await maySend();
      const result = await generateObject({
        model: provider,
        schema: extractionSchema,
        messages,
        maxOutputTokens: 2000,
      });
      const normalized = normalizeExtractedData(result.object);
      aiTimer("structured extraction succeeded", {
        model,
        mode: "generateObject",
      });
      log.info("extraction result", {
        model,
        hasVendor: !!normalized.vendorName,
        hasTotal: !!normalized.totalAmount,
        hasCategory: !!normalized.categoryCode,
        lineItemCount: normalized.lineItems.length,
      });
      return normalized;
    } catch (structuredErr) {
      if (!NoObjectGeneratedError.isInstance(structuredErr))
        throw structuredErr;
      // The answer and the error text can hold what the document says, so
      // neither is logged: only the model and the error's name.
      log.warn("structured output failed, falling back to text parse", {
        model,
        errorName: structuredErr.name,
      });
    }

    // Fallback: generateText + manual JSON parse + Zod coercion
    await maySend();
    const { text } = await generateText({
      model: provider,
      messages,
      maxOutputTokens: 2000,
    });
    aiTimer("text fallback extraction", { model, responseLength: text.length });

    const cleaned = text
      .replace(/```json\n?/g, "")
      .replace(/```\n?/g, "")
      .trim();
    const raw = JSON.parse(cleaned);
    const parsed = extractionSchema.parse(raw);
    const normalized = normalizeExtractedData(parsed);

    log.info("extraction result (fallback)", {
      model,
      hasVendor: !!normalized.vendorName,
      hasTotal: !!normalized.totalAmount,
      hasCategory: !!normalized.categoryCode,
      lineItemCount: normalized.lineItems.length,
    });

    return normalized;
  } catch (err) {
    if (err instanceof ExtractionDeclined) throw err;
    // The message can echo the document or the model's answer: name only.
    log.error("extraction failed", {
      model,
      mimeType,
      errorName: err instanceof Error ? err.name : "unknown",
    });
    return null;
  }
}
