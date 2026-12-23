import { z } from "zod";

/**
 * Stable reason code for a value that is not a number. It is the issue
 * message, so agents get a fixed value and forms translate it
 * (`capability-error.ts`).
 */
export const NUMBER_INVALID_MESSAGE = "number_invalid";

/**
 * A number, or a string that holds one. `z.coerce.number()` turns null, "" and
 * booleans into 0, which would store a price nobody sent; this refuses them.
 */
export const numberInput = z
  .union(
    [
      z.number(),
      z
        .string()
        // Cap the length first: the regex never sees a long string.
        .max(32, { error: NUMBER_INVALID_MESSAGE, abort: true })
        .trim()
        .regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/, NUMBER_INVALID_MESSAGE),
    ],
    {
      error: NUMBER_INVALID_MESSAGE,
    },
  )
  .transform(Number)
  .pipe(z.number());
