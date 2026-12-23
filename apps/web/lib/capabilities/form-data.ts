/**
 * A submitted form as a plain object: one key gives a string, a repeated key
 * gives an array in order. Files and Next.js internal `$ACTION_` keys are
 * skipped.
 */
export function formDataToObject(
  fd: FormData,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of fd.entries()) {
    if (typeof value !== "string" || key.startsWith("$ACTION_")) continue;
    const seen = out[key];
    if (seen === undefined) out[key] = value;
    else out[key] = Array.isArray(seen) ? [...seen, value] : [seen, value];
  }
  return out;
}
