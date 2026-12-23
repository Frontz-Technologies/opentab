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
 * A number, or a string that holds one. `z.coerce.number()` turns null, "" and
 * booleans into 0, which would store a price nobody sent; this refuses them.
 * The limits sit on the number arm, so the JSON schema shows them, and a
 * string is parsed first and then held to the same arm. With `empty`, null and
 * "" are no value: `undefined` (create) or `null` (update, clears the field).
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
