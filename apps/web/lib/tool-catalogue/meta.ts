import { z } from "zod";
import { and, eq, min } from "drizzle-orm";
import { connectorSyncStates } from "@opentab/db/schema";
import { db as defaultDb } from "@/lib/db";
import type { ReportBasis } from "@/lib/reports";
import { connectedStates } from "./connector-status";
import type { ToolContext } from "./types";
import { todayInZone } from "./period";

const MAX_SOURCES = 25;
const MAX_CAVEATS = 16;

/**
 * Things the reader must not assume away: an estimate, a guess, a gap in the
 * data. The text is fixed English per code; a UI translates by code.
 */
export const CAVEAT_TEXT = {
  supplier_credit_notes_not_modelled:
    "Credit notes received from suppliers are not recorded in OpenTab, so they are not subtracted.",
  period_open:
    "The period has not ended yet, so these figures can still change: more documents dated inside it may still be added.",
  missing_vat_is_a_guess:
    "Expenses flagged for missing VAT are a guess: a domestic or unknown supplier and every line at 0% VAT. Some may be correct (exempt or zero-rated).",
  no_connectors:
    "No connector is configured, so these figures cover only what was typed or imported in OpenTab.",
  never_synced:
    "A connector is configured but has not completed a sync yet, so documents from the source may be missing.",
  sync_error:
    "At least one connector failed its last sync, so documents from the source may be missing.",
  vat_period_assumed:
    "No VAT filing period is set for this business, so quarterly (calendar quarters) is assumed.",
  carry_forward_not_modelled:
    "VAT credit carried forward from earlier periods and VAT already paid are not included.",
} as const;

export type CaveatCode = keyof typeof CAVEAT_TEXT;

export const metaSchema = z.object({
  asOf: z.iso.datetime(),
  asOfDate: z.iso.date(),
  timeZone: z.string(),
  currency: z.string().length(3),
  basis: z.object({
    dateField: z.enum(["issue_date", "due_date", "expense_date"]),
    amounts: z.enum(["gross_incl_vat", "net_excl_vat"]),
    statuses: z.array(z.string()),
    creditNotes: z.enum(["netted", "not_applied"]),
    creditNoteStatuses: z.array(z.string()),
    conversion: z.literal("exchange_rate_stored_on_each_document"),
  }),
  sources: z
    .array(
      z.object({
        type: z.enum(["invoices", "invoice", "contact", "expenses", "expense"]),
        id: z.string(),
        label: z.string(),
      }),
    )
    .max(MAX_SOURCES),
  sourceCount: z.number().int(),
  /** Known limits of these figures. Empty when there are none. */
  caveats: z
    .array(
      z.object({
        code: z.enum(Object.keys(CAVEAT_TEXT) as [CaveatCode, ...CaveatCode[]]),
        text: z.string(),
      }),
    )
    .max(MAX_CAVEATS),
  /** Oldest successful connector sync, or null when the org has none. */
  lastSynced: z.iso.datetime().nullable(),
});

export type Meta = z.output<typeof metaSchema>;
export type MetaSource = Meta["sources"][number];

/** Oldest `last_success_at` over the org's connectors, `null` with none. */
async function oldestSync(ctx: ToolContext): Promise<string | null> {
  const [row] = await (ctx.db ?? defaultDb)
    .select({ oldest: min(connectorSyncStates.lastSuccessAt) })
    .from(connectorSyncStates)
    .where(
      and(eq(connectorSyncStates.orgId, ctx.orgId), connectedStates(ctx.orgId)),
    );
  return row?.oldest ? new Date(row.oldest).toISOString() : null;
}

/** Meta block for a tool output. `basis` comes from the reports module. */
export async function buildMeta(
  ctx: ToolContext,
  basis: ReportBasis,
  sources: MetaSource[],
  sourceCount: number = sources.length,
  caveats: CaveatCode[] = [],
): Promise<Meta> {
  const now = ctx.now();
  return {
    asOf: now.toISOString(),
    asOfDate: todayInZone(now, ctx.timeZone),
    timeZone: ctx.timeZone,
    currency: ctx.baseCurrency,
    basis,
    sources: sources.slice(0, MAX_SOURCES),
    sourceCount,
    caveats: caveats.map((code) => ({ code, text: CAVEAT_TEXT[code] })),
    lastSynced: await oldestSync(ctx),
  };
}
