import type { SaleRow, SaleState } from "@/lib/invoicing";

/** Same chips and tokens as the old list. A plain file: the list (client) and the page (server) both read it. */
export const SALE_COLORS: Record<SaleState | "overdue", string> = {
  draft: "bg-surface-container-highest text-on-surface-variant",
  published: "bg-secondary-container text-on-secondary-container",
  sent: "bg-secondary-container text-on-secondary-container",
  paid: "bg-primary-container/20 text-primary",
  cancelled: "bg-tertiary-container/20 text-tertiary",
  accepted: "bg-primary-container/20 text-primary",
  rejected: "bg-tertiary-container/20 text-tertiary",
  converted: "bg-secondary-container text-on-secondary-container",
  overdue: "bg-tertiary-container/20 text-tertiary-container",
};

/** The text key of each state word, in the `invoices` messages. */
export const STATE_KEYS = {
  draft: "statusDraft",
  published: "statusPublished",
  sent: "statusSent",
  paid: "statusPaid",
  cancelled: "statusCancelled",
  accepted: "statusAccepted",
  rejected: "statusRejected",
  converted: "statusConverted",
  overdue: "statusOverdue",
} as const;

/** Unpaid, with something open, and due before today (a due date of today is not late). A quote has no due date, so a sent quote is never overdue. */
export function saleBadge(
  row: Pick<SaleRow, "state" | "openBalance" | "dueDate">,
  today: string,
): keyof typeof STATE_KEYS {
  const late =
    (row.state === "published" || row.state === "sent") &&
    Number(row.openBalance) > 0 &&
    row.dueDate !== null &&
    row.dueDate < today;
  return late ? "overdue" : row.state;
}
