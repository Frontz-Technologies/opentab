import { CREDENTIAL_CHECK_CODES } from "@opentab/country-kit";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import { capabilityReason } from "@/components/forms/capability-error";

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

/**
 * The `testErrors` key and values for a failed login test, from its fixed
 * reason. Any other reason gets the plain "did not accept" text, never free text.
 */
export function credentialTestError(error: CapabilityErrorDto): {
  key: string;
  values: { seconds: number };
} | null {
  const reason = capabilityReason(error);
  if (!reason) return null;
  const seconds = Number(
    error.issues?.find((i) => i.path === "wait")?.message ?? 0,
  );
  const listed =
    reason === "too_soon" ||
    (CREDENTIAL_CHECK_CODES as readonly string[]).includes(reason);
  return {
    key: `testErrors.${listed ? reason : "check_failed"}`,
    values: { seconds },
  };
}
