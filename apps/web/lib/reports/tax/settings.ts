import { z } from "zod";
import { sql } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { OrgTaxSettings } from "./types";

/** Stored shape of `organisation.tax_settings`. Every key is optional. */
export const taxSettingsSchema = z.object({
  entityType: z.enum(["freelancer", "oe", "ee", "ike", "epe", "ae"]).optional(),
  efkaCategory: z.number().int().min(1).max(6).optional(),
  ownerBirthDate: z.string().date().optional(),
  /** Calendar year the business started. */
  businessStartYear: z.number().int().min(1900).max(2100).optional(),
  /** Company or partnership from a conversion or merger: no new-business advance cut. */
  formedByConversionOrMerger: z.boolean().optional(),
  vatPeriod: z.enum(["monthly", "quarterly"]).optional(),
});

/**
 * Malformed values (wrong type, out-of-range key) read as "not set", never as
 * an error, so a bad row cannot break a page. Unknown keys are dropped.
 */
export function parseTaxSettings(value: unknown): OrgTaxSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(taxSettingsSchema.shape)) {
    const parsed = schema.safeParse((value as Record<string, unknown>)[key]);
    if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
  }
  return out as OrgTaxSettings;
}

/**
 * Merges into the stored value inside the UPDATE, so concurrent saves cannot
 * drop each other's keys. A null patch value removes that key.
 */
export function mergedTaxSettings(
  patch: Record<string, string | number | boolean | null>,
) {
  const set = Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== null),
  );
  const removed = Object.entries(patch)
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  const base = sql`CASE WHEN jsonb_typeof(${organisations.taxSettings}) = 'object' THEN ${organisations.taxSettings} ELSE '{}'::jsonb END`;
  return removed.reduce(
    (acc, key) => sql`(${acc}) - ${key}::text`,
    sql`(${base}) || ${JSON.stringify(set)}::jsonb`,
  );
}
