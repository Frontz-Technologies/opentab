import * as reports from "@/app/(app)/reports/actions";
import { unwrapResult } from "@/components/forms/unwrap-result";

/** The report actions with the data of a result, as a screen reads it. */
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
