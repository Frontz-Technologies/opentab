// Fictional data. The expected numbers are worked by hand in ../README.md.
import {
  contacts,
  documentLines,
  documentLineTaxes,
  documents,
  expenseCategories,
  expenseItems,
  expenses,
  organisations,
} from "@opentab/db/schema";
import {
  INVOICE_STATUS as S,
  type TestDb,
} from "../../helpers/tool-catalogue-db";
import type { SaleStatus } from "../../helpers/sale-rows";

export const ORG_REVERSE = "66666666-6666-4666-8666-666666666666";

/**
 * Greek VAT-registered org (quarterly filer): EU customers and one EU supplier
 * at 0% reverse charge, other documents at 24%. VAT figures derive from line
 * items.
 */
export async function seedReverseCharge(db: TestDb): Promise<void> {
  await db.insert(organisations).values({
    id: ORG_REVERSE,
    name: "Reverse Charge Co",
    slug: "reverse-charge",
    defaultCurrency: "EUR",
    countryCode: "GR",
    vatRegistered: true,
    taxSettings: { vatPeriod: "quarterly", entityType: "ike" },
  });
  const money = (n: number) => n.toFixed(2);
  let seq = 0;

  // Sent and paid are both issued; a paid sale is paid in full.
  const sale = async (
    client: string,
    issueDate: string,
    status: SaleStatus,
    net: number,
    rate: number,
  ) => {
    const vat = (net * rate) / 100;
    const [c] = await db
      .insert(contacts)
      .values({ orgId: ORG_REVERSE, displayName: client })
      .returning();
    const [inv] = await db
      .insert(documents)
      .values({
        orgId: ORG_REVERSE,
        kind: "invoice",
        direction: "sale",
        typeCode: "380",
        origin: "manual",
        issuer: "opentab",
        status: "issued",
        number: `RC-${++seq}`,
        contactId: c.id,
        counterpartyName: client,
        issueDate,
        currencyCode: "EUR",
        exchangeRate: "1",
        amountsMode: "recorded",
        lineNetTotal: money(net),
        taxExclusiveTotal: money(net),
        vatTotal: money(vat),
        taxInclusiveTotal: money(net + vat),
        payableTotal: money(net + vat),
        paidTotal: status === S.PAID ? money(net + vat) : "0.00",
      })
      .returning();
    const [line] = await db
      .insert(documentLines)
      .values({
        orgId: ORG_REVERSE,
        documentId: inv.id,
        position: 1,
        name: "Service",
        quantity: "1",
        unitPrice: money(net),
        netAmount: money(net),
      })
      .returning();
    await db.insert(documentLineTaxes).values({
      orgId: ORG_REVERSE,
      documentId: inv.id,
      lineId: line.id,
      taxType: "vat",
      categoryCode: rate > 0 ? "S" : "Z",
      rate: rate.toFixed(4),
      baseAmount: money(net),
      amount: money(vat),
    });
  };

  const categoryIds: Record<string, string> = {};
  for (const [code, name] of [
    ["saas", "Software"],
    ["office", "Office"],
  ]) {
    const [cat] = await db
      .insert(expenseCategories)
      .values({ orgId: ORG_REVERSE, groupCode: "software", code, name })
      .returning();
    categoryIds[name] = cat.id;
  }
  const buy = async (
    category: string | null,
    expenseDate: string,
    net: number,
    rate: number,
    supplier?: { name: string; countryCode: string },
  ) => {
    const vat = (net * rate) / 100;
    const [s] = supplier
      ? await db
          .insert(contacts)
          .values({
            orgId: ORG_REVERSE,
            displayName: supplier.name,
            countryCode: supplier.countryCode,
          })
          .returning()
      : [];
    const [e] = await db
      .insert(expenses)
      .values({
        orgId: ORG_REVERSE,
        contactId: s?.id ?? null,
        categoryId: category ? categoryIds[category] : null,
        expenseNumber: `RCE-${++seq}`,
        expenseDate,
        subtotal: money(net),
        taxAmount: money(vat),
        total: money(net + vat),
      })
      .returning();
    await db.insert(expenseItems).values({
      expenseId: e.id,
      name: "Item",
      unitPrice: money(net),
      taxRate: money(rate),
      taxAmount: money(vat),
      lineTotal: money(net + vat),
    });
  };

  // Q2 2026 sales: two EU customers at 0%, one domestic at 24%.
  await sale("Berlin Handwerk GmbH", "2026-04-08", S.SENT, 2000, 0);
  await sale("Lyon Atelier SARL", "2026-05-12", S.PAID, 1500, 0);
  await sale("Patra Foods AE", "2026-06-18", S.SENT, 1000, 24);
  // Q2 2026 purchases: an EU supplier at 0%, domestic ones at 24%.
  await buy("Software", "2026-04-20", 400, 0, {
    name: "Dublin Cloud Ltd",
    countryCode: "IE",
  });
  await buy("Office", "2026-05-15", 200, 24);
  await buy("Office", "2026-06-05", 100, 24);
  await buy(null, "2026-06-25", 50, 24);
  // The same quarter one year earlier, for the comparison.
  await buy("Software", "2025-05-10", 100, 24);
  await buy("Office", "2025-06-01", 50, 24);
}
