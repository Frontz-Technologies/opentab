import { creditTargets } from "@/lib/expenses/credit-targets";
import { inOrg } from "@/lib/tenancy";
import type { CreditTarget } from "./credit-bill-card";

/** The bills of the organisation as the credit form lists them. */
export async function loadCreditTargets(
  tenant: { orgId: string; userId: string },
  untitled: string,
  billId?: string,
): Promise<CreditTarget[]> {
  const rows = await inOrg(tenant, (db) =>
    creditTargets(db, tenant.orgId, billId),
  );
  return rows.map((b) => ({
    ...b,
    label: [b.number ?? untitled, b.supplierName, b.issueDate]
      .filter(Boolean)
      .join(", "),
  }));
}
