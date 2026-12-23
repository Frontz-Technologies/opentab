import { z } from "zod";

/** US dollars per million tokens. `cachedInput` defaults to `input`. */
const priceSchema = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cachedInput: z.number().nonnegative().optional(),
});
const pricesSchema = z.record(z.string(), priceSchema);

export type ModelPrice = z.infer<typeof priceSchema>;

let cache: { raw: string; prices: Record<string, ModelPrice> } | undefined;

/** `AI_MODEL_PRICES`: JSON object of model id to price. Invalid JSON or shape throws. */
export function getModelPrices(): Record<string, ModelPrice> {
  const raw = process.env.AI_MODEL_PRICES ?? "";
  if (cache?.raw === raw) return cache.prices;
  const prices = raw.trim()
    ? pricesSchema.parse(JSON.parse(raw))
    : ({} as Record<string, ModelPrice>);
  cache = { raw, prices };
  return prices;
}

/** `AI_MONTHLY_BUDGET_USD` in micros per organisation and UTC month; null when unset. */
export function getBudgetMicros(): number | null {
  const raw = process.env.AI_MONTHLY_BUDGET_USD?.trim();
  if (!raw) return null;
  const usd = z.coerce.number().positive().parse(raw);
  return Math.round(usd * 1_000_000);
}

/**
 * Fails at start-up, not on the first call: the price list and the budget must
 * parse, and with a budget set every env-configured model (AI_MODEL_CHAT and
 * AI_MODEL_EXTRACTION) needs a price. A model an organisation picks in its
 * settings is not known here: an unpriced one fails per call with AiConfigError.
 * Messages name the variable, never its value.
 */
export function assertAiUsageConfig(deploymentModels: readonly string[]): void {
  let prices: Record<string, ModelPrice>;
  try {
    prices = getModelPrices();
  } catch {
    throw new Error("AI_MODEL_PRICES is not a valid JSON price list");
  }
  let budget: number | null;
  try {
    budget = getBudgetMicros();
  } catch {
    throw new Error("AI_MONTHLY_BUDGET_USD must be a positive number");
  }
  if (budget === null) return;
  const unpriced = deploymentModels.filter((m) => !prices[m]);
  if (unpriced.length > 0) {
    throw new Error(`AI_MODEL_PRICES has no price for: ${unpriced.join(", ")}`);
  }
}

export type TokenCounts = {
  input: number;
  cachedInput: number;
  output: number;
};

/** Micros: tokens times dollars per million tokens. Null when the model has no price. */
export function computeCostMicros(
  model: string,
  tokens: TokenCounts,
): number | null {
  const price = getModelPrices()[model];
  if (!price) return null;
  const cachedPrice = price.cachedInput ?? price.input;
  const fresh = Math.max(tokens.input - tokens.cachedInput, 0);
  return Math.round(
    fresh * price.input +
      tokens.cachedInput * cachedPrice +
      tokens.output * price.output,
  );
}
