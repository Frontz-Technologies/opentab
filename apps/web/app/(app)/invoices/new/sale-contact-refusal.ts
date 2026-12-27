import type { CapabilityErrorDto } from "@/lib/capabilities";
import { forbiddenMessage } from "@/components/forms/capability-error";

export type Translate = (key: string) => string;

/** The text for a refused create-contact call. `common`, `contacts` and `sale` translate keys of those three message groups. */
export function contactRefusalText(
  error: CapabilityErrorDto,
  t: { common: Translate; contacts: Translate; sale: Translate },
): string {
  if (error.code === "forbidden") return forbiddenMessage(error, t.common);
  if (error.code === "invalid_input") {
    const issue = error.issues?.[0];
    if (issue?.message === "tax_id_unreadable")
      return t.contacts("taxIdUnreadable");
    if (issue?.message === "tax_id_too_long")
      return t.common("capabilityErrors.taxIdTooLong");
    if (issue?.message === "contact_name_required")
      return t.common("capabilityErrors.contactNameRequired");
    if (issue?.path === "email") return t.sale("invalidValue");
    if (issue) return t.contacts("inputTooLong");
    return t.sale("generic");
  }
  return t.sale("generic");
}
