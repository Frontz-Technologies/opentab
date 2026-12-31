// importSales with the error file the screen builds.
import { buildErrorCsv } from "@/lib/import/core/error-csv";
import {
  importSales,
  type OrgWork,
  type SalesImport,
} from "@/lib/import/sales/run";

const asKeys = (key: string, values?: Record<string, string | number>) =>
  `${key} ${Object.values(values ?? {}).join(" ")}`;

export async function importSalesFile(work: OrgWork, input: SalesImport) {
  const result = await importSales(work, input);
  const { refused } = result;
  return {
    ...result,
    errorCsv: refused.length ? buildErrorCsv(refused, asKeys) : null,
  };
}
