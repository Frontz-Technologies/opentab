import { getCountryProvider } from "@/lib/country";
import type { VatCardData } from "@/lib/reports";
import type { ExecutionContext } from "../core/context";
import { readVatPosition } from "./insights/get-vat-position";

/**
 * Period parts for the card texts. The month name has a sentence form (Greek
 * genitive) and a capitalised one.
 */
function periodParts(start: string, net: number, locale: string) {
  const date = new Date(`${start}T00:00:00Z`);
  const month = Number(start.slice(5, 7));
  // A bare month can come out in the sentence form (Greek genitive), so the
  // nominative comes from a month-and-year date.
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
 * VAT card figures from the same reader the chat's get_vat_position uses, so
 * they cannot disagree. Null when not registered, no report or no figures. A
 * failed query throws: the caller runs it in a savepoint.
 */
export async function loadVatCardData(
  ctx: ExecutionContext,
  org: { vatRegistered: boolean | null; countryCode: string | null },
  reclaimsVat?: boolean,
): Promise<VatCardData | null> {
  if (org.vatRegistered === false) return null;
  if (!getCountryProvider(org.countryCode).capabilities.vatReport) return null;
  const current = await readVatPosition(ctx, "current", reclaimsVat);
  const previous = await readVatPosition(ctx, "previous", reclaimsVat);
  if (!current.figures || !previous.figures) return null;
  return {
    kind: current.period.kind,
    currency: current.currency,
    current: periodParts(
      current.period.start,
      current.figures.netPayable,
      ctx.org.locale,
    ),
    previous: periodParts(
      previous.period.start,
      previous.figures.netPayable,
      ctx.org.locale,
    ),
    daysLeft: current.period.daysLeft,
  };
}
