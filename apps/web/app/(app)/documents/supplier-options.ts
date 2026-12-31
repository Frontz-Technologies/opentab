import { asc, eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import type { ExceptionView } from "@/lib/documents";
import { inOrg } from "@/lib/tenancy";

export interface SupplierOption {
  id: string;
  name: string;
}

/** The contacts "Name the supplier" offers; read only when a card asks. */
export async function supplierOptions(
  orgId: string,
  userId: string,
  rows: Pick<ExceptionView, "draftBlockedBy">[],
): Promise<SupplierOption[]> {
  if (!rows.some((r) => r.draftBlockedBy === "supplier_required")) return [];
  return inOrg({ orgId, userId }, (db) =>
    db
      .select({ id: contacts.id, name: contacts.displayName })
      .from(contacts)
      .where(eq(contacts.orgId, orgId))
      .orderBy(asc(contacts.displayName)),
  );
}
