import { db } from "@/lib/db";
import { getInputVat, getOutputVat } from "./queries";
import type { DbInstance } from "./sql";
import type { VatReportData } from "./types";

/**
 * The VAT report figures for a period: output VAT (sales), input VAT
 * (purchases) and the difference. The VAT page and the tool catalogue both
 * call this, so `netPayable` is one formula. Negative `netPayable` means more
 * VAT was paid on purchases than was collected. `rateLabels` maps a rate to
 * the label the country shows (`24` to "Standard 24%").
 */
export async function getVatPosition(
  orgId: string,
  start: Date,
  end: Date,
  rateLabels: ReadonlyMap<number, string> = new Map(),
  dbInstance: DbInstance = db,
): Promise<VatReportData> {
  const [output, input] = await Promise.all([
    getOutputVat(orgId, start, end, dbInstance),
    getInputVat(orgId, start, end, dbInstance),
  ]);
  const label = (row: { rate: number; label: string }) =>
    rateLabels.get(row.rate) ?? row.label;
  const totalOutput = output.reduce((s, r) => s + r.vatAmount, 0);
  const totalInput = input.reduce((s, r) => s + r.vatAmount, 0);
  return {
    output: output.map((row) => ({ ...row, label: label(row) })),
    input: input.map((row) => ({ ...row, label: label(row) })),
    totalOutput,
    totalInput,
    netPayable: totalOutput - totalInput,
  };
}
