import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { getCountryProvider } from "@/lib/country";
import {
  REVENUE_BASIS,
  describeBasis,
  getExpenseTotal,
  getRevenue,
  parseTaxSettings,
} from "@/lib/reports";
import { syncCaveats } from "./connector-status";
import { buildMeta, type CaveatCode } from "./meta";
import { todayInZone } from "@/lib/reports";
import { defineCapability } from "../../core/define";
import type { ExecutionContext } from "../../core/context";
import {
  STATEMENT,
  inputSchema,
  outputSchema,
} from "./get-tax-set-aside.schema";
import { roundMoney, utcDate } from "./shared";
import {
  calculatorEntity,
  buildScenarios,
  setAsideStatus,
  withTableCheck,
  type SetAsideStatus,
} from "./tax-set-aside-maths";

const NOTES: Record<Exclude<SetAsideStatus, "ok">, string> = {
  needs_settings:
    "The business type and EFKA category are needed for the estimate. They can be set in the company settings. No tax amount is given.",
  entity_not_supported:
    "The estimate covers freelancers and partnerships only. No tax amount is given.",
  rules_not_available:
    "OpenTab has no tax rules for this country and year. No tax amount is given.",
  currency_not_supported:
    "The tax tables are in euro and this business keeps its books in another currency. No tax amount is given.",
  unsupported_country:
    "A tax estimate is not available for this country in OpenTab.",
};

function noteFor(
  status: SetAsideStatus,
  missingTable: { table: string; year: number } | null,
): string | null {
  if (missingTable) {
    return `No ${missingTable.table} tax table for ${missingTable.year}. No tax amount is given.`;
  }
  return status === "ok" ? null : NOTES[status];
}

// With the fallback, start-year and two sync caveats the list reaches 17 (MAX_CAVEATS in meta.ts).
const ESTIMATE_CAVEATS: CaveatCode[] = [
  "tax_freelancer_only",
  "tax_rules_unreviewed",
  "tax_income_basis",
  "tax_expenses_all",
  "tax_efka_not_deducted",
  "tax_youth_relief_not_applied",
  "tax_no_allowances",
  "tax_withheld_not_offset",
  "tax_annualised_straight_line",
  "tax_set_aside_not_tracked",
  "tax_minimum_income_not_modelled",
  "tax_contributions_double_counted",
  "supplier_credit_notes_partial",
];

/** The three freelancer-only caveats; one partnership caveat replaces them. */
const FREELANCER_ONLY_CAVEATS: CaveatCode[] = [
  "tax_freelancer_only",
  "tax_youth_relief_not_applied",
  "tax_minimum_income_not_modelled",
];

/**
 * A halved advance (`advanceReduced` from the calculator) gets its caveat
 * instead of minimum income (from year 4) for a freelancer, so the list never
 * grows. Partnerships swap the freelancer-only caveats for one partnership
 * caveat and add the halved-advance caveat.
 */
function estimateCaveats(
  advanceReduced: boolean,
  startYearSet: boolean,
  fallback: boolean,
  entityType: ReturnType<typeof calculatorEntity>,
): CaveatCode[] {
  // No start year: the calculator assumes the full advance, so say so.
  const noStartYear = startYearSet ? [] : ["tax_start_year_not_set" as const];
  if (entityType !== "freelancer") {
    return [
      "tax_partnership_estimate",
      ...(advanceReduced ? ["tax_first_year_advance_halved" as const] : []),
      ...noStartYear,
      ...ESTIMATE_CAVEATS.filter((c) => !FREELANCER_ONLY_CAVEATS.includes(c)),
      ...(fallback ? ["tax_rules_prior_year" as const] : []),
    ];
  }
  return [
    ...ESTIMATE_CAVEATS.map((c) =>
      advanceReduced && c === "tax_minimum_income_not_modelled"
        ? ("tax_first_year_advance_halved" as const)
        : c,
    ),
    ...noStartYear,
    ...(fallback ? ["tax_rules_prior_year" as const] : []),
  ];
}

async function readSettings(ctx: ExecutionContext) {
  const [org] = await ctx.db
    .select({ taxSettings: organisations.taxSettings })
    .from(organisations)
    .where(eq(organisations.id, ctx.principal.orgId));
  return parseTaxSettings(org?.taxSettings);
}

export const getTaxSetAside = defineCapability({
  name: "get_tax_set_aside",
  entity: "insight",
  operation: "act",
  action: "get_tax_set_aside",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Tax set-aside estimate",
  description:
    "A rough estimate of the income tax and social security (EFKA) to set aside for the current calendar year. " +
    "It is an estimate, not tax advice: always say so, with the figure. Quote statement and read meta.caveats before giving a number; never say 'you owe'. " +
    "yearToDate is what is recorded from 1 January to today. scenarios.yearToDate taxes only that; scenarios.annualised scales it to a full year and is null early in the year. " +
    "setAsideNow is income tax plus advanceDueNextYear plus EFKA for the efkaMonths counted (months begun so far in yearToDate, 12 in annualised); efkaForYear covers only those months; advanceDueNextYear is also shown on its own. " +
    "Only status ok has tax amounts: for another status say why (note, missingSettings) and give no amount. " +
    "If rules.fallback is true, the rules of rules.year are used for taxYear: say which year's rules the figure is based on. " +
    describeBasis(REVENUE_BASIS),
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx) => {
    const provider = getCountryProvider(ctx.org.countryCode);
    const today = todayInZone(ctx.now(), ctx.org.timeZone);
    const taxYear = Number(today.slice(0, 4));
    const from = `${taxYear}-01-01`;
    const settings = await readSettings(ctx);
    const [rev, exp] = await Promise.all([
      getRevenue(ctx.principal.orgId, utcDate(from), utcDate(today), ctx.db),
      getExpenseTotal(
        ctx.principal.orgId,
        utcDate(from),
        utcDate(today),
        ctx.db,
      ),
    ]);
    const revenue = roundMoney(rev.total);
    const expenses = roundMoney(exp.total);
    const calculate = provider.calculateTax;
    const rulesYear = provider.taxRules?.year ?? null;
    const { status: baseStatus, missingSettings } = setAsideStatus({
      supportsTaxProjection: provider.capabilities.taxProjection && !!calculate,
      rulesYear,
      taxYear,
      currency: ctx.org.baseCurrency,
      entityType: settings.entityType,
      efkaCategory: settings.efkaCategory,
    });

    const entityType = calculatorEntity(settings.entityType);
    // A year with no tax table gives no figure, whatever the settings are.
    const checked = withTableCheck(baseStatus, provider, taxYear);
    let { status, missingTable } = checked;
    let scenarios = null;
    let advanceReduced = false;
    if (status === "ok" && calculate) {
      const rules = {
        entityType,
        efkaCategory: settings.efkaCategory ?? 1,
        businessStartYear: settings.businessStartYear,
        formedByConversionOrMerger: settings.formedByConversionOrMerger,
        taxYear,
      };
      const built = buildScenarios(
        calculate,
        rules,
        { revenue, expenses },
        today,
      );
      if (built.missing) {
        status = "rules_not_available";
        missingTable = built.missing;
      } else {
        ({ advanceReduced, ...scenarios } = built);
      }
    }

    const fallback = rulesYear !== null && rulesYear < taxYear;
    // A company or partnership from a conversion or merger has no reduction to look up.
    const startYearSet =
      settings.businessStartYear !== undefined ||
      (entityType !== "freelancer" && !!settings.formedByConversionOrMerger);
    const caveats: CaveatCode[] = scenarios
      ? estimateCaveats(advanceReduced, startYearSet, fallback, entityType)
      : [
          "tax_income_basis",
          "tax_expenses_all",
          "supplier_credit_notes_partial",
        ];
    caveats.push(...(await syncCaveats(ctx)));
    const reviewedOn = provider.taxRules?.reviewedOn ?? null;
    return {
      status,
      isEstimate: true as const,
      statement: STATEMENT as typeof STATEMENT,
      note: noteFor(status, missingTable),
      taxYear,
      currency: ctx.org.baseCurrency,
      rules: {
        year: rulesYear,
        fallback,
        reviewStatus: provider.taxRules
          ? reviewedOn
            ? ("reviewed" as const)
            : ("unreviewed" as const)
          : null,
        reviewedOn,
      },
      settings: {
        entityType: settings.entityType ?? null,
        efkaCategory: settings.efkaCategory ?? null,
        businessStartYear: settings.businessStartYear ?? null,
        formedByConversionOrMerger: settings.formedByConversionOrMerger ?? null,
      },
      missingSettings: missingSettings as ("entityType" | "efkaCategory")[],
      yearToDate: {
        from,
        to: today,
        revenue,
        expenses,
        profit: roundMoney(revenue - expenses),
        invoiceCount: rev.count,
        expenseCount: exp.count,
      },
      scenarios,
      meta: await buildMeta(
        ctx,
        REVENUE_BASIS,
        [
          {
            type: "invoices" as const,
            id: `tax-income:${from}..${today}`,
            label: "Invoices and credit notes this year",
          },
          {
            type: "expenses" as const,
            id: `tax-expenses:${from}..${today}`,
            label: "Expenses this year",
          },
        ],
        undefined,
        caveats,
      ),
    };
  },
});
