// Fictional data. The expected numbers are worked by hand in ../README.md.
import {
  ORG_B,
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  type TestDb,
} from "../../helpers/tool-catalogue-db";
import type { SaleStatus } from "../../helpers/sale-rows";

export async function seedPartialPayments(db: TestDb): Promise<void> {
  const ids: Record<string, string> = {};
  for (const name of ["Alpha Foods", "Beta Labs", "Gamma Studio", "Delta Oy"]) {
    ids[name] = await addContact(db, ORG_B, name);
  }
  // All issued on 2026-01-15, no VAT: gross = net.
  const inv = (
    client: string,
    status: SaleStatus,
    total: string,
    balance: string,
    dueDate: string | null,
  ) =>
    addInvoice(db, {
      orgId: ORG_B,
      contactId: ids[client],
      contactName: client,
      issueDate: "2026-01-15",
      status,
      total,
      balance,
      dueDate,
    });

  await inv("Alpha Foods", S.SENT, "1000.00", "400.00", "2026-04-20");
  await inv("Beta Labs", S.SENT, "500.00", "500.00", "2026-06-20");
  await inv("Beta Labs", S.SENT, "800.00", "300.00", "2026-05-30");
  await inv("Gamma Studio", S.SENT, "250.00", "250.00", "2026-07-15");
  await inv("Gamma Studio", S.PUBLISHED, "600.00", "600.00", "2026-08-14");
  await inv("Delta Oy", S.SENT, "120.00", "120.00", null);
  await inv("Alpha Foods", S.SENT, "900.00", "900.00", "2026-03-01");
  // Not unpaid: fully paid, and a draft.
  await inv("Delta Oy", S.PAID, "700.00", "0.00", "2026-02-15");
  await inv("Delta Oy", S.DRAFT, "400.00", "400.00", "2026-02-15");
}
