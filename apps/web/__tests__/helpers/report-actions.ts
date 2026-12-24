import * as dashboard from "@/app/(app)/dashboard/actions";
import * as reports from "@/app/(app)/reports/actions";
import { unwrapResult } from "@/components/forms/unwrap-result";

/** The report and dashboard actions with the data of a result, as a screen reads it. */
export const getDashboardData = async (
  ...args: Parameters<typeof dashboard.getDashboardData>
) => unwrapResult(await dashboard.getDashboardData(...args));

export const hasAnyData = async () =>
  unwrapResult(await dashboard.hasAnyData()).hasData;

export const getPnlReport = async (
  ...args: Parameters<typeof reports.getPnlReport>
) => unwrapResult(await reports.getPnlReport(...args));

export const exportPnlCsv = async (
  ...args: Parameters<typeof reports.exportPnlCsv>
) => unwrapResult(await reports.exportPnlCsv(...args)).csv;

export const getVatReport = async (
  ...args: Parameters<typeof reports.getVatReport>
) => unwrapResult(await reports.getVatReport(...args));

export const resolveReportPeriod = async (
  ...args: Parameters<typeof reports.resolveReportPeriod>
) => unwrapResult(await reports.resolveReportPeriod(...args));
