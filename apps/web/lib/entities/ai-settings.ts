import { z } from "zod";

// Shape only. The base URL rules (scheme, address ranges) live in
// `lib/ai/base-url.ts` and run in the server action.
export const updateAiSettingsSchema = z.object({
  enabled: z.boolean(),
  chatModel: z.string().min(1).max(100).nullable(),
  extractionModel: z.string().min(1).max(100).nullable(),
  apiKey: z.string().trim().optional().default(""),
  receiptExtractionEnabled: z.boolean().default(true),
  baseUrl: z.string().trim().max(2048).nullable().optional(),
});

export type AiSettingsInput = z.input<typeof updateAiSettingsSchema>;
