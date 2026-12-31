// Fictional data. The expected numbers are worked by hand in ../README.md.
import { organisations } from "@opentab/db/schema";
import {
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  type TestDb,
} from "../../helpers/tool-catalogue-db";
import { testOrg } from "@opentab/db/test-utils";

export const ORG_AGEING = "55555555-5555-4555-8555-555555555555";

/**
 * Unpaid invoices due 0, 1, 30, 31, 60, 61, 90, 91 days before 2026-07-15, each
 * with its own balance, so a one-day bucket shift changes a total.
 */
export async function seedAgeingEdges(db: TestDb): Promise<void> {
  await db.insert(organisations).values(
    testOrg({
      id: ORG_AGEING,
      name: "Ageing Edges Co",
      slug: "ageing-edges",
      defaultCurrency: "EUR",
    }),
  );
  const contactId = await addContact(db, ORG_AGEING, "Edge Client");
  const due: [string, string][] = [
    ["2026-07-15", "5.00"],
    ["2026-07-14", "10.00"],
    ["2026-06-15", "20.00"],
    ["2026-06-14", "40.00"],
    ["2026-05-16", "80.00"],
    ["2026-05-15", "160.00"],
    ["2026-04-16", "320.00"],
    ["2026-04-15", "640.00"],
  ];
  for (const [dueDate, amount] of due) {
    await addInvoice(db, {
      orgId: ORG_AGEING,
      contactId,
      contactName: "Edge Client",
      issueDate: "2026-01-10",
      status: S.SENT,
      total: amount,
      dueDate,
    });
  }
}
