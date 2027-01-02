/** A CSV expense states amounts only: its rate is the country's own when it fits. */
import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLineTaxes, organisations } from "@opentab/db/schema";
import { writeBill } from "@/lib/import/bills/write";
import { loadContactIndex } from "@/lib/import/sales/contacts";
import { asApp, createOrg } from "../books/writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => {
  await teardown();
});

it.each([
  ["DE", "19.0000"],
  ["GR", "19.0500"],
])("a total of 10.00 with 1.60 VAT in %s", async (countryCode, rate) => {
  const org = await createOrg(db);
  await db
    .update(organisations)
    .set({ countryCode })
    .where(eq(organisations.id, org));

  await asApp(db, org, async (tx) =>
    writeBill(
      tx,
      org,
      {
        expenseDate: "2026-03-10",
        supplierName: "Acme",
        total: "10.00",
        taxAmount: "1.60",
        currencyCode: "EUR",
        __exchangeRate: "1",
      },
      "row-1",
      await loadContactIndex(tx, org),
    ),
  );

  const [tax] = await db
    .select({ rate: documentLineTaxes.rate })
    .from(documentLineTaxes)
    .where(eq(documentLineTaxes.orgId, org));
  expect(tax.rate).toBe(rate);
});
