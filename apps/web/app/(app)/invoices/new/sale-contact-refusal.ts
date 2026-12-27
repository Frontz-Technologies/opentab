import type { CapabilityErrorDto } from "@/lib/capabilities";
import { forbiddenMessage } from "@/components/forms/capability-error";

export type ContactField = "company" | "email" | "vatNumber" | "addressLine1";

type Translate = (key: string) => string;

/**
 * The refusal of a create-contact call: `text` to show the client, and `field`
 * — the path of the first issue — when it names one of the form's own inputs,
 * only for `invalid_input`. `common`, `contacts` and `sale` translate keys of
 * those three message groups.
 */
export function contactRefusal(
  error: CapabilityErrorDto,
  t: { common: Translate; contacts: Translate; sale: Translate },
): { text: string; field?: ContactField } {
  if (error.code === "forbidden")
    return { text: forbiddenMessage(error, t.common) };
  if (error.code === "invalid_input") {
    const issue = error.issues?.[0];
    const field: ContactField | undefined =
      issue?.path === "company" ||
      issue?.path === "email" ||
      issue?.path === "vatNumber" ||
      issue?.path === "addressLine1"
        ? issue.path
        : undefined;
    let text: string;
    if (issue?.message === "tax_id_unreadable")
      text = t.contacts("taxIdUnreadable");
    else if (issue?.message === "tax_id_too_long")
      text = t.common("capabilityErrors.taxIdTooLong");
    else if (issue?.message === "contact_name_required")
      text = t.common("capabilityErrors.contactNameRequired");
    else if (issue?.path === "email") text = t.sale("invalidValue");
    else if (issue) text = t.contacts("inputTooLong");
    else text = t.sale("generic");
    return field ? { text, field } : { text };
  }
  return { text: t.sale("generic") };
}
