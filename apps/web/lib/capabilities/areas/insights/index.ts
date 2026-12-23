import { defineEntity } from "../../core/entities";
import { getAccountantChecklist } from "./get-accountant-checklist";
import { getExpenseBreakdown } from "./get-expense-breakdown";
import { getRevenueSummary } from "./get-revenue-summary";
import { getSyncStatus } from "./get-sync-status";
import { getTaxSetAside } from "./get-tax-set-aside";
import { getVatPositionTool } from "./get-vat-position";
import { listExpenseExceptions } from "./list-expense-exceptions";
import { listTopClients } from "./list-top-clients";
import { listUnpaidInvoices } from "./list-unpaid-invoices";
import { searchDocumentsTool } from "./search-documents";

export const insightEntity = defineEntity({
  name: "insight",
  title: "Business insight",
  description:
    "Read-only figures and lists answering business questions, from the report pages' queries.",
  singleton: true,
});

/** The ten assistant tools, read-only. */
export const insightCapabilities = [
  getRevenueSummary,
  listTopClients,
  listUnpaidInvoices,
  getExpenseBreakdown,
  listExpenseExceptions,
  getVatPositionTool,
  getSyncStatus,
  searchDocumentsTool,
  getTaxSetAside,
  getAccountantChecklist,
];
