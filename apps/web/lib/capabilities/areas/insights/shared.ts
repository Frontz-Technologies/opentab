import { z } from "zod";
import { PERIOD_PRESETS, resolvePeriod, todayInZone } from "@/lib/reports";
import type { ResolvedPeriod } from "@/lib/reports";
import type { ExecutionContext } from "../../core/context";
import { CapabilityError } from "../../core/errors";

/** Input fields shared by the period-based tools. */
export const periodInputShape = {
  period: z.enum(PERIOD_PRESETS).default("this_month"),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
};

export const periodOutputSchema = z.object({
  preset: z.enum(PERIOD_PRESETS),
  start: z.iso.date(),
  end: z.iso.date(),
});

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round1(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

/** Percentage with one decimal, or null when the whole is not positive. */
export function percentOf(part: number, whole: number): number | null {
  return whole > 0 ? round1((part / whole) * 100) : null;
}

/** Resolves the period in the user's time zone; bad input is a CapabilityError. */
export function periodFor(
  ctx: ExecutionContext,
  input: { period?: ResolvedPeriod["preset"]; from?: string; to?: string },
): ResolvedPeriod {
  try {
    return resolvePeriod(input, todayInZone(ctx.now(), ctx.org.timeZone));
  } catch (e) {
    throw new CapabilityError(
      "invalid_input",
      e instanceof Error
        ? e.message.replace(/^invalid_period: /, "")
        : "invalid period",
    );
  }
}

/** Date at UTC midnight, so `toISOString().slice(0, 10)` is the same day. */
export function utcDate(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00Z`);
}
