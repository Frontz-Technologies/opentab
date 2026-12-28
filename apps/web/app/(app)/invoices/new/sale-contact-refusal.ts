import type { CapabilityErrorDto, CapabilityIssue } from "@/lib/capabilities";
import { forbiddenMessage } from "@/components/forms/capability-error";

const CONTACT_FIELDS = [
  "company",
  "email",
  "vatNumber",
  "addressLine1",
] as const;

export type ContactField = (typeof CONTACT_FIELDS)[number];

type Translate = (key: string) => string;

function issueText(
  issue: CapabilityIssue | undefined,
  t: { common: Translate; contacts: Translate; sale: Translate },
): string {
  if (!issue) return t.sale("generic");
  if (issue.message === "tax_id_unreadable")
    return t.contacts("taxIdUnreadable");
  if (issue.message === "tax_id_too_long")
    return t.common("capabilityErrors.taxIdTooLong");
  if (issue.message === "contact_name_required")
    return t.common("capabilityErrors.contactNameRequired");
  if (issue.path === "email") return t.sale("invalidValue");
  return t.contacts("inputTooLong");
}

/** The text to show for a refused create-contact call, and the form field it
 * is about when the issue names one of the form's own inputs. */
export function contactRefusal(
  error: CapabilityErrorDto,
  t: { common: Translate; contacts: Translate; sale: Translate },
): { text: string; field?: ContactField } {
  if (error.code === "forbidden")
    return { text: forbiddenMessage(error, t.common) };
  if (error.code !== "invalid_input") return { text: t.sale("generic") };
  const issue = error.issues?.[0];
  const field = CONTACT_FIELDS.find((f) => f === issue?.path);
  return { text: issueText(issue, t), ...(field && { field }) };
}
