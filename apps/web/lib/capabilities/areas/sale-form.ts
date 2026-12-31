import { z } from "zod";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { reasonError } from "../core/errors";
import { lookUpRate } from "./documents/rate";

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
  title: "Get the exchange rate of a sale",
  description:
    "Returns the day's rate of a foreign currency against the company's own, or says that none is known.",
  input: z.strictObject({ currency: z.string().length(3), date: z.iso.date() }),
  output: z.object({ rate: z.string() }),
  // The rate may come from an outside source: looked up before the transaction.
  prepare: (input, orgId) => lookUpRate(orgId, input),
  handler: async (_ctx, _input, found) => {
    if (!found?.rate) {
      throw reasonError(
        "unavailable",
        "No exchange rate for this date",
        "exchange_rate_required",
      );
    }
    return { rate: found.rate };
  },
});
