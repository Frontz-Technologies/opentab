import { z } from "zod";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { getFxRate } from "@/lib/fx";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { reasonError } from "../core/errors";

export const exchangeRateEntity = defineEntity({
  name: "exchange_rate",
  title: "exchange rate",
  description: "The rate of a day against the company's own currency.",
  singleton: true,
});

/** What the sale, quote and payment forms look up while they are filled in. */
export const getSaleRate = defineCapability({
  name: "get_sale_rate",
  entity: "exchange_rate",
  operation: "get",
  effect: "read",
  risk: "R0",
  permission: "books.write",
  surfaces: ["web"],
  // The rate may come from an outside source: no transaction stays open.
  db: "none",
  title: "Get the exchange rate of a sale",
  description:
    "Returns the day's rate of a foreign currency against the company's own, or says that none is known.",
  input: z.strictObject({ currency: z.string().length(3), date: z.iso.date() }),
  output: z.object({ rate: z.string() }),
  handler: async (ctx, { currency, date }) => {
    const found = await getFxRate(
      new Date(`${date}T00:00:00Z`),
      currency as SupportedCurrencyCode,
      ctx.org.baseCurrency as SupportedCurrencyCode,
    );
    if (found.kind !== "Hit" && found.kind !== "StaleFallbackUsed") {
      throw reasonError(
        "unavailable",
        "No exchange rate for this date",
        "exchange_rate_required",
      );
    }
    return { rate: found.value.rate.toFixed(8) };
  },
});
