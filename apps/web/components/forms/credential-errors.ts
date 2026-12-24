import type { CapabilityErrorDto } from "@/lib/capabilities";

/** Field messages by field name, from the issues of a refused input. */
export function fieldErrorsOf(
  error: CapabilityErrorDto,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const { path, message } of error.issues ?? []) {
    if (path === "reason" || path === "input") continue;
    (out[path] ??= []).push(message);
  }
  return out;
}
