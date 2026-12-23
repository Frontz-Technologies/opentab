import { z } from "zod";
import { and, eq, min } from "drizzle-orm";
import { connectorSyncStates } from "@opentab/db/schema";
import type { ReportBasis } from "@/lib/reports";
import { connectedStates, mydataEnabledFor } from "./connector-status";
import type { ExecutionContext } from "../../core/context";
import { todayInZone } from "@/lib/reports";

const MAX_SOURCES = 25;
// The longest list is a freelancer estimate: 14 caveats, the start-year one and two sync ones.
const MAX_CAVEATS = 20;

/**
 * Things the reader must not assume away: an estimate, a guess, a gap in the
 * data. The text is fixed English per code; a UI translates by code.
 */
export const CAVEAT_TEXT = {
  supplier_credit_notes_partial:
    "Supplier credit notes are subtracted only when they were synced from the tax office; one that was not transmitted there is not recorded.",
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
  month_open: "The month has not ended yet, so the checklist can still change.",
  vat_period_assumed:
    "No VAT filing period is set for this business, so monthly is assumed.",
  carry_forward_not_modelled:
    "VAT credit carried forward from earlier periods and VAT already paid are not included.",
  tax_freelancer_only: "The estimate is for a freelancer (sole trader) only.",
  tax_partnership_estimate:
    "The estimate uses the partnership's 22% income tax rate. On double-entry books, 5% tax on distributed profit is not included. The business fee (τέλος επιτηδεύματος) is not included. The advance is halved only in the first three years of a new partnership that did not come from a conversion or merger. EFKA is shown for one partner (the chosen category); each other insured partner pays their own.",
  tax_rules_unreviewed:
    "The tax rates and brackets used cover one tax year and have not been reviewed by an accountant.",
  tax_rules_prior_year:
    "The tax rules for this year are not in OpenTab yet, so the latest earlier rules are used.",
  tax_income_basis:
    "Income is sales without VAT by invoice issue date, not money received. Credit notes are subtracted.",
  tax_expenses_all:
    "Every expense recorded in OpenTab counts as deductible, by expense date, with no limits by category. Expenses are without VAT only when the business reclaims VAT.",
  tax_efka_not_deducted:
    "EFKA is the chosen category's monthly amount times the months counted: the months begun so far for the year to date, 12 for the full-year scenario. It is not subtracted from taxable income, so the income tax is overstated.",
  tax_youth_relief_not_applied:
    "Reduced rates for young freelancers are not applied, so the income tax is overstated for them.",
  tax_no_allowances:
    "Allowances, tax credits, other income, losses carried forward, and trade or municipal fees are not included.",
  tax_withheld_not_offset:
    "Tax already withheld and advance payments already made are not subtracted, so the amount still to set aside may be lower.",
  tax_annualised_straight_line:
    "The full-year scenario scales the year to date in a straight line by days, with no seasonality.",
  tax_set_aside_not_tracked:
    "OpenTab does not know how much money has already been set aside.",
  tax_minimum_income_not_modelled:
    "The minimum income the tax office presumes for the self-employed applies from the 4th year of activity. It is not modelled, so with a low profit the real tax and advance can be higher.",
  tax_first_year_advance_halved:
    "The advance is halved because the start year set for this business is in the reduced period: the first year with business income for a freelancer, the first three years from the start declaration for a company or partnership. After that the full advance is due.",
  tax_start_year_not_set:
    "No start year is set for this business, so the full advance is assumed. A new business pays half the advance: in its first year with business income (freelancer) or in its first three years from the start declaration (company or partnership). Set the year in the company settings.",
  tax_contributions_double_counted:
    "Social security contributions that were also entered as expenses are counted twice.",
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
    creditNotes: z.enum(["netted", "reduce_balance", "negative_expenses"]),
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
async function oldestSync(ctx: ExecutionContext): Promise<string | null> {
  const mydataEnabled = await mydataEnabledFor(ctx);
  const [row] = await ctx.db
    .select({ oldest: min(connectorSyncStates.lastSuccessAt) })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, ctx.principal.orgId),
        connectedStates(ctx.principal.orgId, mydataEnabled),
      ),
    );
  return row?.oldest ? new Date(row.oldest).toISOString() : null;
}

/** Meta block for a tool output. `basis` comes from the reports module. */
export async function buildMeta(
  ctx: ExecutionContext,
  basis: ReportBasis,
  sources: MetaSource[],
  sourceCount: number = sources.length,
  caveats: CaveatCode[] = [],
): Promise<Meta> {
  const now = ctx.now();
  return {
    asOf: now.toISOString(),
    asOfDate: todayInZone(now, ctx.org.timeZone),
    timeZone: ctx.org.timeZone,
    currency: ctx.org.baseCurrency,
    basis,
    sources: sources.slice(0, MAX_SOURCES),
    sourceCount,
    caveats: caveats.map((code) => ({ code, text: CAVEAT_TEXT[code] })),
    lastSynced: await oldestSync(ctx),
  };
}
