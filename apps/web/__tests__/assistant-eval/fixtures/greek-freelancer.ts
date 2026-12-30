// Fictional data. The expected numbers are worked by hand in ../README.md.
import {
  ORG_A,
  addContact,
  addInvoice,
  addCreditNote,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  type TestDb,
} from "../../helpers/tool-catalogue-db";
import type { SaleStatus } from "../../helpers/sale-rows";

const money = (n: number) => n.toFixed(2);

export async function seedGreekFreelancer(db: TestDb): Promise<void> {
  const ids: Record<string, string> = {};
  for (const name of ["Nea Techni IKE", "Kafe Anemos", "Studio Delta"]) {
    ids[name] = await addContact(db, ORG_A, name);
  }
  const inv = (
    client: string,
    issueDate: string,
    status: SaleStatus,
    net: number,
    vat: number,
  ) =>
    addInvoice(db, {
      orgId: ORG_A,
      contactId: ids[client],
      contactName: client,
      issueDate,
      status,
      total: money(net + vat),
      taxAmount: money(vat),
    });

  // 2026
  await inv("Nea Techni IKE", "2026-01-20", S.PAID, 1000, 240);
  await inv("Kafe Anemos", "2026-02-10", S.PAID, 500, 65);
  await inv("Nea Techni IKE", "2026-03-05", S.SENT, 2000, 480);
  await inv("Studio Delta", "2026-04-12", S.PAID, 800, 192);
  await inv("Nea Techni IKE", "2026-05-18", S.SENT, 1500, 360);
  await inv("Kafe Anemos", "2026-06-10", S.PAID, 300, 39);
  await inv("Studio Delta", "2026-06-30", S.SENT, 1200, 288);
  await inv("Nea Techni IKE", "2026-07-01", S.SENT, 700, 168);
  // Never counted: a draft and a cancelled invoice.
  await inv("Kafe Anemos", "2026-06-15", S.DRAFT, 999, 0);
  await inv("Nea Techni IKE", "2026-05-20", S.CANCELLED, 888, 0);
  // 2025, for the year-earlier comparison.
  await inv("Nea Techni IKE", "2025-03-15", S.PAID, 1000, 240);
  await inv("Studio Delta", "2025-09-01", S.PAID, 1500, 360);
  await inv("Kafe Anemos", "2025-11-20", S.SENT, 500, 65);

  await addCreditNote(db, {
    orgId: ORG_A,
    contactId: ids["Nea Techni IKE"],
    contactName: "Nea Techni IKE",
    issueDate: "2026-06-20",
    status: CN.PUBLISHED,
    total: "124.00",
    taxAmount: "24.00",
  });
}
