import { z } from "zod";

// The wizard sends at most 3 samples of 32 characters per unmapped header
// (`buildSamplesByHeader`), so anything larger is not from the wizard.
const MAX_HEADERS = 1000;
const MAX_HEADER_CHARS = 500;
const MAX_SAMPLES = 3;
const MAX_SAMPLE_CHARS = 32;

export const aiSuggestionsInputSchema = z.object({
  unmappedHeaders: z.array(z.string().max(MAX_HEADER_CHARS)).max(MAX_HEADERS),
  samplesByHeader: z
    .record(
      z.string().max(MAX_HEADER_CHARS),
      z.array(z.string().max(MAX_SAMPLE_CHARS)).max(MAX_SAMPLES),
    )
    .refine((v) => Object.keys(v).length <= MAX_HEADERS),
});

export type AiSuggestionsInput = z.infer<typeof aiSuggestionsInputSchema>;
