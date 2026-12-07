import { getCountryProvider } from "@/lib/country";
import {
  executeTool,
  getCatalogueTool,
  type ToolContext,
} from "@/lib/tool-catalogue";
import type { VatCardData } from "@/lib/reports";

/** The fields of the `get_vat_position` answer the card reads. */
type VatPosition = {
  status: string;
  currency: string;
  period: { kind: "monthly" | "quarterly"; start: string; daysLeft: number };
  figures: { netPayable: number } | null;
};

/** "December" in the user's language, or "Q4 2026" for a quarter. */
function periodName(
  kind: "monthly" | "quarterly",
  start: string,
  locale: string,
): string {
  if (kind === "quarterly") {
    const quarter = Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1;
    return `Q${quarter} ${start.slice(0, 4)}`;
  }
  const month = new Intl.DateTimeFormat(locale, {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${start}T00:00:00Z`));
  return month.charAt(0).toLocaleUpperCase(locale) + month.slice(1);
}

/**
 * Both amounts of the dashboard's VAT card come from the `get_vat_position`
 * tool, the same call the chat makes, so the card, the VAT report and the
 * chat cannot disagree. Nothing runs for an organisation that is not
 * registered or has no VAT report. Any failure gives null: the card is left
 * out and the dashboard still loads.
 */
export async function loadVatCardData(
  ctx: ToolContext,
  org: { vatRegistered: boolean | null; countryCode: string | null },
): Promise<VatCardData | null> {
  if (org.vatRegistered === false) return null;
  if (!getCountryProvider(org.countryCode).capabilities.vatReport) return null;
  const tool = getCatalogueTool("get_vat_position");
  if (!tool) return null;
  try {
    const [current, previous] = (await Promise.all([
      executeTool(tool, ctx, { which: "current" }),
      executeTool(tool, ctx, { which: "previous" }),
    ])) as VatPosition[];
    if (!current.figures || !previous.figures) return null;
    return {
      currency: current.currency,
      current: {
        name: periodName(current.period.kind, current.period.start, ctx.locale),
        net: current.figures.netPayable,
      },
      previous: {
        name: periodName(
          previous.period.kind,
          previous.period.start,
          ctx.locale,
        ),
        net: previous.figures.netPayable,
      },
      daysLeft: current.period.daysLeft,
    };
  } catch {
    return null;
  }
}
