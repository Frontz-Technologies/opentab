import type { CapabilityErrorDto } from "@/lib/capabilities";

const KEYS: Partial<Record<CapabilityErrorDto["code"], string>> = {
  not_found: "capabilityErrors.notFound",
  conflict: "capabilityErrors.conflict",
  invalid_state: "capabilityErrors.invalidState",
  unavailable: "capabilityErrors.unavailable",
  external_failed: "capabilityErrors.externalFailed",
};

/**
 * The text for a failed capability result. `t` translates keys of the `common`
 * namespace. A refused role gets `common.noPermission`; field errors show the
 * messages of their issues.
 */
export function capabilityErrorMessage(
  error: CapabilityErrorDto,
  t: (key: string) => string,
): string {
  if (error.code === "forbidden") return t("noPermission");
  if (error.code === "invalid_input" && error.issues?.length) {
    return error.issues.map((i) => i.message).join(", ");
  }
  return t(KEYS[error.code] ?? "capabilityErrors.generic");
}
