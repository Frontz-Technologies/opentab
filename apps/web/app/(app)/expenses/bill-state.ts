import type { BillState } from "@/lib/expenses/bill-list";

/** The badge colour of each state of an expense. */
export const BILL_STATE_COLORS: Record<BillState, string> = {
  unpaid: "bg-tertiary-container/20 text-tertiary",
  partly_paid: "bg-tertiary-container/20 text-tertiary",
  paid: "bg-primary-container/20 text-primary",
  credit: "bg-secondary-container text-on-secondary-container",
  credited: "bg-secondary-container text-on-secondary-container",
  nothing_due: "bg-primary-container/20 text-primary",
  void: "bg-surface-container-highest text-on-surface-variant",
};
