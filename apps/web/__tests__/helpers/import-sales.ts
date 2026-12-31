// importSales over one whole file, with the error file the wizard builds.
import { buildErrorCsv } from "@/lib/import/core/error-csv";
import {
  importSales,
  planSales,
  type OrgWork,
  type SalesImport,
} from "@/lib/import/sales/run";

export type SalesFile = Omit<SalesImport, "plan">;

const asKeys = (key: string, values?: Record<string, string | number>) =>
  `${key} ${Object.values(values ?? {}).join(" ")}`;

export async function importSalesFile(work: OrgWork, input: SalesFile) {
  const plan = planSales(input.orgId, input.kind, input.rows);
  const result = await importSales(work, { ...input, plan });
  const { refused } = result;
  return {
    ...result,
    failed: refused.length,
    errorCsv: refused.length ? buildErrorCsv(refused, asKeys) : null,
  };
}
