import { storedErrorsText } from "@opentab/country-kit";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import { capabilityErrorMessage } from "./capability-error";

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

// A failed connection test carries the service's own words (a code or a fixed
// text), so these codes show the message, translated like a stored error.
const TEST_TEXT = [
  "not_found",
  "unavailable",
  "invalid_state",
  "external_failed",
];

/** The text for a failed connection test. */
export function testFailureText(
  error: CapabilityErrorDto,
  t: (key: string) => string,
  tTransport: Parameters<typeof storedErrorsText>[1],
): string {
  return TEST_TEXT.includes(error.code)
    ? storedErrorsText(error.message, tTransport)
    : capabilityErrorMessage(error, t);
}
