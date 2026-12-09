import type { CatalogueTool } from "./types";
import { getExpenseBreakdown } from "./tools/get-expense-breakdown";
import { listExpenseExceptions } from "./tools/list-expense-exceptions";
import { getVatPositionTool } from "./tools/get-vat-position";
import { getRevenueSummary } from "./tools/get-revenue-summary";
import { listTopClients } from "./tools/list-top-clients";
import { listUnpaidInvoices } from "./tools/list-unpaid-invoices";
import { getSyncStatus } from "./tools/get-sync-status";
import { searchDocumentsTool } from "./tools/search-documents";
import { getAccountantChecklist } from "./tools/get-accountant-checklist";
import { getTaxSetAside } from "./tools/get-tax-set-aside";

/** Every tool, read-only. Add new tools here and nowhere else. */
export const catalogueTools: readonly CatalogueTool[] = [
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

const byName = new Map(catalogueTools.map((t) => [t.name, t]));
if (byName.size !== catalogueTools.length) {
  throw new Error("tool-catalogue: duplicate tool name");
}

export function getCatalogueTool(name: string): CatalogueTool | undefined {
  return byName.get(name);
}
