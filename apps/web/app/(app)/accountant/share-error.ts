import type { CapabilityErrorDto, CapabilityOutput } from "@/lib/capabilities";
import { capabilityReason } from "@/components/forms/capability-error";

export type CreatedShare = CapabilityOutput<"create_accountant_share_link">;

const REASONS = ["emailUnavailable", "packageLimit", "orgLimit", "sendFailed"];

export function shareErrorKey(error: CapabilityErrorDto): string {
  if (error.code === "forbidden") return "forbidden";
  if (error.code === "invalid_input") return "invalid";
  if (error.code === "not_found") return "notFound";
  const reason = capabilityReason(error);
  return reason && REASONS.includes(reason) ? reason : "failed";
}
