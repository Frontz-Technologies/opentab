import { z } from "zod";

/**
 * Stable reason codes for a refused number. They are the issue messages, so
 * agents get fixed values and forms translate them (`capability-error.ts`).
 */
export const NUMBER_INVALID_MESSAGE = "number_invalid";
export const NUMBER_NOT_WHOLE_MESSAGE = "number_not_whole";
export const NUMBER_OUT_OF_RANGE_MESSAGE = "number_out_of_range";

type NumberLimits = { min?: number; max?: number; int?: boolean };
type Empty = "undefined" | "null";

/**
 * `z.coerce.number()` turns null, "" and booleans into 0, a price nobody sent;
 * this refuses them.
 */
export function numberInput<E extends Empty | undefined = undefined>({
  min,
  max,
  int,
  empty,
}: NumberLimits & { empty?: E } = {}): z.ZodType<
  number | (E extends "null" ? null : E extends "undefined" ? undefined : never)
> {
  let num = z.number({ error: NUMBER_INVALID_MESSAGE });
  if (int) num = num.multipleOf(1, { error: NUMBER_NOT_WHOLE_MESSAGE });
  if (min !== undefined)
    num = num.min(min, { error: NUMBER_OUT_OF_RANGE_MESSAGE });
  if (max !== undefined)
    num = num.max(max, { error: NUMBER_OUT_OF_RANGE_MESSAGE });
  const text = z
    .string()
    // Cap the length first: the regex never sees a long string.
    .max(32, { error: NUMBER_INVALID_MESSAGE, abort: true })
    .trim()
    .regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/, NUMBER_INVALID_MESSAGE)
    .transform(Number)
    .pipe(num);
  const arms: z.ZodType[] = [num, text];
  if (empty) {
    const none = empty === "null" ? null : undefined;
    arms.push(z.union([z.null(), z.literal("")]).transform(() => none));
  }
  return z.union(arms as [z.ZodType, z.ZodType], {
    error: NUMBER_INVALID_MESSAGE,
  }) as never;
}

const GROUPED = /^\d{1,3}(?:([.,\s\u00a0\u202f'’])\d{3})+(?:(?!\1)[.,]\d+)?$/u;

/**
 * Digits with a dot: one currency sign at either end, separators as groups of
 * three or one decimal sign, else null.
 */
function toDotText(raw: string): string | null {
  const body = raw
    .trim()
    .replace(/^[€$£¥]\s*|\s*[€$£¥]$/u, "")
    .trim();
  if (/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(body)) return body.replace(",", ".");
  const grouped = GROUPED.exec(body);
  if (!grouped) return null;
  const group = grouped[1];
  const decimal = group === "," ? "." : ",";
  return body.split(group).join("").replace(decimal, ".").replace(",", ".");
}

/**
 * Nothing is guessed or rounded: "1,234" as a quantity can mean 1.234 or 1234,
 * so it is null. Zero is a value.
 */
export function readDecimal(v: unknown, max: 2 | 4 | 6): string | null {
  let text: string;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    text = String(v);
  } else if (typeof v === "string" && v.length <= 32) {
    const dotted = toDotText(v);
    if (dotted === null) return null;
    text = dotted;
    // "1,234" in a quantity is 1.234 or 1234. A price has too many decimals
    // for it to be one, so only the quantity needs this check.
    if (max !== 2 && /^[1-9]\d{0,2},\d{3}$/.test(v.replace(/[€$£¥\s]/g, "")))
      return null;
  } else return null;

  const m = /^(\d*)(?:\.(\d+))?$/.exec(text);
  if (!m || (m[1] === "" && m[2] === undefined)) return null;
  const whole = m[1];
  const fraction = m[2] ?? "";
  if (fraction.length > max) return null;
  const int = whole.replace(/^0+(?=\d)/, "") || "0";
  const frac = fraction.replace(/0+$/, "");
  return frac ? `${int}.${frac}` : int;
}

const decimalText = z.union(
  [z.number(), z.string().max(32, { error: NUMBER_INVALID_MESSAGE })],
  { error: NUMBER_INVALID_MESSAGE },
);

const toDecimal =
  (max: 2 | 4 | 6, top?: number) =>
  (v: number | string, ctx: z.RefinementCtx): string => {
    const read = readDecimal(v, max);
    if (read === null) {
      ctx.issues.push({
        code: "custom",
        message: NUMBER_INVALID_MESSAGE,
        input: v,
      });
      return z.NEVER;
    }
    if (top !== undefined && Number(read) > top) {
      ctx.issues.push({
        code: "custom",
        message: NUMBER_OUT_OF_RANGE_MESSAGE,
        input: v,
      });
      return z.NEVER;
    }
    return read;
  };

/**
 * As `numberInput` but through `readDecimal`; above `top` is
 * `number_out_of_range`.
 */
export function decimalInput(max: 2 | 4 | 6, top?: number): z.ZodType<string> {
  return decimalText.transform(toDecimal(max, top)) as never;
}

/** As `decimalInput`, but null and "" are no value and come out as `none`. */
export function optionalDecimalInput<E extends null | undefined>(
  max: 2 | 4 | 6,
  top: number,
  none: E,
): z.ZodType<string | E> {
  return z
    .union([decimalText, z.null()], { error: NUMBER_INVALID_MESSAGE })
    .transform((v, ctx) =>
      v === null || v === "" ? none : toDecimal(max, top)(v, ctx),
    ) as never;
}
