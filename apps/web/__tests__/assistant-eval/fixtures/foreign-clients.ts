// Fictional data. The expected numbers are worked by hand in ../README.md.
import { organisations } from "@opentab/db/schema";
import {
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  type TestDb,
} from "../../helpers/tool-catalogue-db";
import type { SaleStatus } from "../../helpers/sale-rows";
import { testOrg } from "@opentab/db/test-utils";

export const ORG_FOREIGN = "44444444-4444-4444-8444-444444444444";

/** EUR books, with US dollar, pound and euro clients. No VAT. */
export async function seedForeignClients(db: TestDb): Promise<void> {
  await db.insert(organisations).values(
    testOrg({
      id: ORG_FOREIGN,
      name: "Foreign Clients Co",
      slug: "foreign-clients",
      defaultCurrency: "EUR",
    }),
  );
  const ids: Record<string, string> = {};
  for (const name of ["Acme Design LLC", "Thames Studio Ltd", "Rhein GmbH"]) {
    ids[name] = await addContact(db, ORG_FOREIGN, name);
  }
  // The exchange rate is stored on each invoice: EUR per one unit.
  const inv = (
    client: string,
    issueDate: string,
    status: SaleStatus,
    total: string,
    balance: string,
    dueDate: string,
    currencyCode: string,
    exchangeRate: string,
  ) =>
    addInvoice(db, {
      orgId: ORG_FOREIGN,
      contactId: ids[client],
      contactName: client,
      issueDate,
      status,
      total,
      balance,
      dueDate,
      currencyCode,
      exchangeRate,
    });

  await inv(
    "Acme Design LLC",
    "2026-02-10",
    S.SENT,
    "1000.00",
    "1000.00",
    "2026-06-01",
    "USD",
    "0.900000",
  );
  await inv(
    "Acme Design LLC",
    "2026-03-15",
    S.PAID,
    "500.00",
    "0.00",
    "2026-04-15",
    "USD",
    "0.920000",
  );
  await inv(
    "Thames Studio Ltd",
    "2026-04-20",
    S.SENT,
    "800.00",
    "800.00",
    "2026-07-01",
    "GBP",
    "1.150000",
  );
  await inv(
    "Rhein GmbH",
    "2026-05-05",
    S.SENT,
    "600.00",
    "600.00",
    "2026-08-15",
    "EUR",
    "1.000000",
  );
  // 2025, for the year-earlier comparison; still unpaid.
  await inv(
    "Thames Studio Ltd",
    "2025-02-01",
    S.SENT,
    "400.00",
    "400.00",
    "2025-03-01",
    "GBP",
    "1.200000",
  );
}
