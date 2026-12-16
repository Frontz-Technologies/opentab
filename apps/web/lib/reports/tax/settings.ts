import { z } from "zod";
import { sql } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { OrgTaxSettings } from "./types";

/** Stored shape of `organisation.tax_settings`. Every key is optional. */
export const taxSettingsSchema = z.object({
  entityType: z.enum(["freelancer", "oe", "ee", "ike", "epe", "ae"]).optional(),
  efkaCategory: z.number().int().min(1).max(6).optional(),
  ownerBirthDate: z.string().date().optional(),
  isFirstYear: z.boolean().optional(),
  vatPeriod: z.enum(["monthly", "quarterly"]).optional(),
});

/**
 * Reads the stored value. Anything malformed (not an object, wrong types, a
 * key out of range) reads as "not set" for that key, never as an error, so a
 * bad row cannot break a page. Unknown keys are dropped.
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
 * SQL value for `organisation.tax_settings` that keeps every stored key and
 * changes only the ones in `patch` (a `null` removes a key). It runs inside
 * the UPDATE, so two saves at once cannot drop each other's keys.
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
