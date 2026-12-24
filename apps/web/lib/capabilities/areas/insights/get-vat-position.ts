import type { Db } from "@opentab/db";
import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { getCountryProvider } from "@/lib/country";
import { listExceptions } from "@/lib/documents";
import {
  REVENUE_BASIS,
  describeBasis,
  getVatPosition,
  parseTaxSettings,
  resolveReclaimsVat,
  vatPeriodRange,
} from "@/lib/reports";
import { syncCaveats } from "./connector-status";
import { countOpenFlagsInPeriod } from "./count-open-flags";
import { buildMeta, type CaveatCode } from "./meta";
import { todayInZone } from "@/lib/reports";
import { defineCapability } from "../../core/define";
import type { ExecutionContext } from "../../core/context";
import { inputSchema, outputSchema } from "./get-vat-position.schema";
import { roundMoney, utcDate } from "./shared";

const DAY_MS = 86_400_000;
const NO_DUE_DATE =
  "No filing deadline is defined for this country in OpenTab. Do not state one.";
const NOT_REGISTERED =
  "The business is not marked as VAT registered, so there is no VAT position. The VAT status can be set in the company settings.";
const UNSUPPORTED =
  "A VAT position is not available for this country in OpenTab.";

type Registration = { registered: boolean; source: "setting" | "detected" };

async function readRegistration(
  ctx: ExecutionContext,
  db: Db,
  reclaimsVat?: boolean,
): Promise<{ registration: Registration; taxSettings: unknown }> {
  const [org] = await db
    .select({
      vatRegistered: organisations.vatRegistered,
      taxSettings: organisations.taxSettings,
    })
    .from(organisations)
    .where(eq(organisations.id, ctx.principal.orgId));
  if (org?.vatRegistered != null) {
    return {
      registration: { registered: org.vatRegistered, source: "setting" },
      taxSettings: org.taxSettings,
    };
  }
  return {
    registration: {
      registered:
        reclaimsVat ?? (await resolveReclaimsVat(ctx.principal.orgId, db)),
      source: "detected",
    },
    taxSettings: org?.taxSettings,
  };
}

function direction(net: number): "payable" | "credit" | "zero" {
  if (net > 0) return "payable";
  return net < 0 ? "credit" : "zero";
}

function daysBetween(from: string, to: string): number {
  return Math.round((utcDate(to).getTime() - utcDate(from).getTime()) / DAY_MS);
}

async function readDataGaps(db: Db, orgId: string, from: string, to: string) {
  const exceptions = await listExceptions(orgId, { period: { from, to } }, db);
  const count = (kind: string) =>
    new Set(
      exceptions
        .filter((e) => e.kind === kind)
        .map((e) => e.expenseId ?? e.inboundDocumentId),
    ).size;
  return {
    expensesMissingVat: count("expense_missing_vat"),
    unprocessedSourceRecords: count("unprocessed_source_record"),
    openFlags: await countOpenFlagsInPeriod(db, orgId, exceptions, {
      from,
      to,
    }),
  };
}

/**
 * The VAT position of the current or previous filing period. `reclaimsVat`
 * is a result the caller already has, so the dashboard asks it once.
 */
export async function readVatPosition(
  ctx: ExecutionContext,
  which: "current" | "previous",
  reclaimsVat?: boolean,
) {
  const db = ctx.db;
  const provider = getCountryProvider(ctx.org.countryCode);
  const { registration, taxSettings } = await readRegistration(
    ctx,
    db,
    reclaimsVat,
  );
  const today = todayInZone(ctx.now(), ctx.org.timeZone);
  const range = vatPeriodRange(
    parseTaxSettings(taxSettings).vatPeriod,
    today,
    which,
  );
  const complete = today > range.end;
  const caveats: CaveatCode[] = [
    "carry_forward_not_modelled",
    "supplier_credit_notes_partial",
  ];
  if (range.assumed) caveats.push("vat_period_assumed");
  if (!complete) caveats.push("period_open");

  const supported = provider.capabilities.vatReport;
  const hasFigures = supported && registration.registered;
  let figures = null;
  let dataGaps = null;
  if (hasFigures) {
    const position = await getVatPosition(
      ctx.principal.orgId,
      utcDate(range.start),
      utcDate(range.end),
      new Map(provider.vatRates.map((r) => [r.rate, r.label])),
      db,
    );
    const totalOutput = roundMoney(position.totalOutput);
    const totalInput = roundMoney(position.totalInput);
    const net = roundMoney(position.netPayable);
    const rounded = (rows: typeof position.output) =>
      rows.map((r) => ({
        ...r,
        taxableBase: roundMoney(r.taxableBase),
        vatAmount: roundMoney(r.vatAmount),
      }));
    figures = {
      outputVat: rounded(position.output),
      inputVat: rounded(position.input),
      totalOutput,
      totalInput,
      netPayable: net,
      direction: direction(net),
    };
    dataGaps = await readDataGaps(
      db,
      ctx.principal.orgId,
      range.start,
      range.end,
    );
    if (dataGaps.expensesMissingVat > 0) {
      caveats.push("missing_vat_is_a_guess");
    }
    caveats.push(...(await syncCaveats(ctx)));
  }

  return {
    status: !supported
      ? ("unsupported_country" as const)
      : registration.registered
        ? ("ok" as const)
        : ("not_vat_registered" as const),
    registeredSource: supported ? registration.source : null,
    note: !supported
      ? UNSUPPORTED
      : registration.registered
        ? null
        : NOT_REGISTERED,
    currency: ctx.org.baseCurrency,
    period: {
      kind: range.period,
      source: range.assumed
        ? ("default_assumed" as const)
        : ("setting" as const),
      start: range.start,
      end: range.end,
      complete,
      daysLeft: complete ? 0 : daysBetween(today, range.end),
    },
    figures,
    dataGaps,
    dueDate: null,
    dueDateNote: NO_DUE_DATE,
    meta: await buildMeta(
      ctx,
      REVENUE_BASIS,
      hasFigures
        ? [
            {
              type: "invoices" as const,
              id: `vat-output:${range.start}..${range.end}`,
              label: "Invoices and credit notes in the period",
            },
            {
              type: "expenses" as const,
              id: `vat-input:${range.start}..${range.end}`,
              label: "Expenses in the period",
            },
          ]
        : [],
      undefined,
      caveats,
    ),
  };
}

export const getVatPositionTool = defineCapability({
  name: "get_vat_position",
  entity: "insight",
  operation: "act",
  action: "get_vat_position",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "VAT position",
  description:
    "VAT collected on sales (output), VAT paid on purchases (input) and the difference for the business's VAT filing period: which = current (default) or previous. " +
    "netPayable is output minus input; a negative value means a credit (direction says which). " +
    "The period follows the business's own setting; period.source default_assumed means it was not set and monthly is assumed. " +
    "Read period.complete and meta.caveats before stating a figure as final: an open period can still change, and VAT credit carried forward is not included. " +
    "dataGaps counts documents that may be missing or in conflict (missing VAT, unprocessed source records, open flags).status not_vat_registered or unsupported_country has no figures: say so and use note. dueDate is always null: never state a deadline. " +
    describeBasis(REVENUE_BASIS) +
    " Amounts are VAT amounts per rate; sales are dated by issue date, purchases by expense date.",
  input: inputSchema,
  output: outputSchema,
  handler: (ctx, input) => readVatPosition(ctx, input.which),
});
