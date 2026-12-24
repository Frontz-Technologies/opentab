import type { CapabilityResult } from "@/lib/capabilities";

/** The data of a result a screen cannot go on without; a failure throws. */
export function unwrapResult<T>(result: CapabilityResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}
