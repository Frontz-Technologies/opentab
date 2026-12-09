import { getCountryProvider } from "@/lib/country";
import {
  executeTool,
  getCatalogueTool,
  type ToolContext,
} from "@/lib/tool-catalogue";
import type { VatCardData } from "@/lib/reports";

/** The fields of the `get_vat_position` answer the card reads. */
type VatPosition = {
  currency: string;
  period: { kind: "monthly" | "quarterly"; start: string; daysLeft: number };
  figures: { netPayable: number } | null;
};

/**
 * The parts of a period the card texts choose from. The month is named in the
 * user's language: inside a sentence ("de diciembre", Greek genitive) and at
 * the start of one (capitalised).
 */
function periodParts(start: string, net: number, locale: string) {
  const date = new Date(`${start}T00:00:00Z`);
  const month = Number(start.slice(5, 7));
  // The month name alone can come out in the sentence form (Greek genitive),
  // so the nominative is read from a month-and-year date and the sentence form
  // from a day-and-month one.
  const monthOf = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" })
      .formatToParts(date)
      .find((p) => p.type === "month")?.value ?? "";
  const standalone = monthOf({ month: "long", year: "numeric" });
  const inSentence = monthOf({ month: "long", day: "numeric" });
  return {
    net,
    year: Number(start.slice(0, 4)),
    quarter: Math.floor((month - 1) / 3) + 1,
    month: inSentence,
    monthHead:
      standalone.charAt(0).toLocaleUpperCase(locale) + standalone.slice(1),
  };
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
      kind: current.period.kind,
      currency: current.currency,
      current: periodParts(
        current.period.start,
        current.figures.netPayable,
        ctx.locale,
      ),
      previous: periodParts(
        previous.period.start,
        previous.figures.netPayable,
        ctx.locale,
      ),
      daysLeft: current.period.daysLeft,
    };
  } catch {
    return null;
  }
}
