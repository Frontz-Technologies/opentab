import { z } from "zod";

// Shape only. The base URL rules (scheme, address ranges) live in
// `lib/ai/base-url.ts` and run in the capability. A field left out keeps its
// stored value; a blank key keeps the stored key.
export const updateAiSettingsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  chatModel: z.string().min(1).max(100).nullable().optional(),
  extractionModel: z.string().min(1).max(100).nullable().optional(),
  apiKey: z.string().trim().max(2000).optional(),
  receiptExtractionEnabled: z.boolean().optional(),
  baseUrl: z.string().trim().max(2048).nullable().optional(),
});

export const checkModelSchema = z.strictObject({
  model: z.string().trim().min(1).max(100),
  baseUrl: z.string().trim().max(2048).nullable().optional(),
});

/** What the form shows but has not saved: tested as typed, never stored. */
export const testAiConnectionSchema = z.strictObject({
  apiKey: z.string().trim().max(2000).optional(),
  baseUrl: z.string().trim().max(2048).nullable().optional(),
  chatModel: z.string().max(100).nullable().optional(),
  extractionModel: z.string().max(100).nullable().optional(),
});

export type AiSettingsInput = z.input<typeof updateAiSettingsSchema>;
