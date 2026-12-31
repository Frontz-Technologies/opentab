import { resolveExpenseRows, type RowResult } from "@/lib/import";
import { importBills } from "@/lib/import/bills";
import { inOrg } from "@/lib/tenancy";

// Commits the rows of an expense file as bills: categories and rates are looked
// up first, outside any transaction; each bill then writes in its own inOrg
// scope.
export async function commitBills(input: {
  orgId: string;
  userId: string;
  rows: RowResult<Record<string, unknown>>[];
  fileRows: Record<string, string>[];
}) {
  const { orgId, userId, fileRows } = input;
  const rows = await resolveExpenseRows(orgId, input.rows, fileRows);
  return importBills((fn) => inOrg({ orgId, userId }, fn), {
    orgId,
    rows,
    fileRows,
  });
}
