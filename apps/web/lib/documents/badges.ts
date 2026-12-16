import { EXPENSE_SOURCE, INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";

/** Where a document is found, shown as a badge. */
export type DocumentBadge = "mydata" | "email" | "upload" | "opentab";

export type BadgeInput = {
  type: "expense" | "invoice" | "source";
  /** `expense.source` of an expense. */
  expenseSource?: string | null;
  /** `invoice.origin` of an invoice. */
  invoiceOrigin?: string | null;
  /** Sources of the document's non-ignored linked source rows. */
  linkedSources: Iterable<string>;
  /** An attachment the user added, not one that came from a source row. */
  hasManualAttachment?: boolean;
};

const UPLOADED_EXPENSE_SOURCES: string[] = [
  EXPENSE_SOURCE.MANUAL,
  EXPENSE_SOURCE.AI_EXTRACT,
];

/**
 * The badges for one document, in a fixed order (myDATA, Email, Upload,
 * OpenTab) and without repeats. A document linked to two sources shows both.
 */
export function deriveBadges(input: BadgeInput): DocumentBadge[] {
  const sources = new Set(input.linkedSources);
  const fromMydata = [...sources].some((s) => s.startsWith("mydata_"));
  const fromMailbox =
    sources.has(INBOUND_DOCUMENT_SOURCE.MAILBOX) ||
    input.expenseSource === EXPENSE_SOURCE.EMAIL;
  const uploaded =
    input.hasManualAttachment === true ||
    (input.type === "expense" &&
      UPLOADED_EXPENSE_SOURCES.includes(input.expenseSource ?? ""));
  const inApp =
    (input.type === "invoice" && input.invoiceOrigin !== "external") ||
    (input.type === "expense" &&
      input.expenseSource === EXPENSE_SOURCE.RECURRING);

  const badges: DocumentBadge[] = [];
  if (fromMydata) badges.push("mydata");
  if (fromMailbox) badges.push("email");
  if (uploaded) badges.push("upload");
  if (inApp) badges.push("opentab");
  return badges;
}
