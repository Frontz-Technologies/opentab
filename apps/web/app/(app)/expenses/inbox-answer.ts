import type { CapabilityErrorDto } from "@/lib/capabilities";

/** The text key of an inbox write that booked nothing and names no document. */
export function inboxRefusalKey(kind: string): string {
  if (kind === "booked") return "inboxBooked";
  return kind === "busy" ? "inboxBusy" : "changedElsewhere";
}

/** The text key of a refused inbox write, or null where the general words do. */
export function inboxErrorKey(error: CapabilityErrorDto): string | null {
  if (error.code === "not_found") return "inboxGone";
  const reason = error.issues?.find((i) => i.path === "reason")?.message;
  if (reason === "ignored") return "inboxIgnored";
  if (reason === "file_gone") return "inboxFileGone";
  return reason === "credit_note" ? "inboxCreditNote" : null;
}

/** What stops the form on a refused inbox write; none leaves it to the form. */
export function inboxStop(error: CapabilityErrorDto) {
  const key = inboxErrorKey(error);
  return key ? { key } : undefined;
}
