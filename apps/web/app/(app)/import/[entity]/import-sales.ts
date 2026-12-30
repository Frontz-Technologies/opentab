import { getTranslations } from "next-intl/server";
import { importSales, resolveRates, type SaleKind } from "@/lib/import";
import { inOrg } from "@/lib/tenancy";
import type { RowResult } from "@/lib/import/core/types";

type SettledRows = RowResult<Record<string, unknown>>[];

export const SALE_KINDS: Partial<Record<string, SaleKind>> = {
  invoices: "invoice",
  "credit-notes": "credit_note",
};

// Commits settled invoice or credit note rows through importSales: rates are
// looked up first, outside any transaction, so a document without a rate
// creates no contact; each document then writes in its own inOrg scope.
export async function commitSales(input: {
  orgId: string;
  userId: string;
  kind: SaleKind;
  rows: SettledRows;
  fileRows: Record<string, string>[];
  settle: (rows: SettledRows) => SettledRows;
  t: Awaited<ReturnType<typeof getTranslations<"import">>>;
  createContacts: boolean;
  pricesIncludeTax: boolean;
}) {
  const { orgId, userId, kind, settle, t } = input;
  const resolved = settle(
    await resolveRates(
      orgId,
      input.rows,
      input.fileRows,
      "issueDate",
      (currency, base, date) => t("errorNoRate", { currency, base, date }),
    ),
  );
  return importSales((fn) => inOrg({ orgId, userId }, fn), {
    orgId,
    kind,
    rows: resolved,
    fileRows: input.fileRows,
    createContacts: input.createContacts,
    pricesIncludeTax: input.pricesIncludeTax,
    t: (key, values) => t(key, values),
  });
}
