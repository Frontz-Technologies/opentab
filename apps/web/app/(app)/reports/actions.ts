"use server";

import { runAction } from "@/lib/capabilities";

/** First and last day of a report date button, in the user's time zone. */
export async function resolveReportPeriod(preset: string) {
  return runAction("resolve_report_period", { preset });
}

export async function getPnlReport(startDate: string, endDate: string) {
  return runAction("get_pnl_report", { startDate, endDate });
}

export async function exportPnlCsv(startDate: string, endDate: string) {
  return runAction("export_pnl_csv", { startDate, endDate });
}

export async function getVatReport(startDate: string, endDate: string) {
  return runAction("get_vat_report", { startDate, endDate });
}
