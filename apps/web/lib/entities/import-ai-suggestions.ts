import { z } from "zod";
import {
  IMPORTERS,
  MAX_SAMPLE_CHARS,
  MAX_SAMPLES_PER_COLUMN,
} from "@/lib/import";

// Not re-exported from `index.ts`: it pulls in the importers, which client
// code that imports the entity barrel must not load.
const MAX_HEADERS = 1000;
const MAX_HEADER_CHARS = 500;

const importerKeys = Object.keys(IMPORTERS) as [string, ...string[]];

export const aiSuggestionsInputSchema = z.object({
  entityKey: z.enum(importerKeys),
  unmappedHeaders: z.array(z.string().max(MAX_HEADER_CHARS)).max(MAX_HEADERS),
  samplesByHeader: z
    .record(
      z.string().max(MAX_HEADER_CHARS),
      z.array(z.string().max(MAX_SAMPLE_CHARS)).max(MAX_SAMPLES_PER_COLUMN),
    )
    .refine((v) => Object.keys(v).length <= MAX_HEADERS),
});

export type AiSuggestionsInput = Omit<
  z.infer<typeof aiSuggestionsInputSchema>,
  "entityKey"
>;
