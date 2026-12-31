import type { Db } from "@opentab/db";
import {
  createBill,
  createDocument,
  createDocumentLink,
  type NewDocument,
} from "@/lib/books";
import { toDocumentLines } from "@/lib/invoicing";
import type { Rng } from "./rng";
import { EXPENSE_MEMOS } from "./data-pool";

// Keyed on the stable groupCode, not the country-prefixed code. Without these
// the demo shows €600/month in expenses vs a €38K narrative.
const EXPENSE_AMOUNT_BY_GROUP: Record<string, [number, number]> = {
  salaries: [2800, 3800], // monthly payroll per engineer
  rent: [1800, 1800], // monthly office rent
  servers: [600, 1500], // AWS / Hetzner / Vercel monthly
  utilities: [200, 350], // DEI bill
  telecom: [180, 280], // Cosmote Business monthly
  hardware: [2400, 4800], // laptop / monitor
  software: [50, 400], // GitHub / Linear / Figma / JetBrains
  travel: [380, 1600], // flights + hotels
  meals: [35, 140], // team lunch
  professional_services: [800, 800], // accountant quarterly
  car: [450, 450], // lease quarterly
  bank_fees: [20, 80],
  marketing: [500, 2500],
  training: [400, 2400],
  taxes_contributions: [500, 3000],
  transport: [30, 120],
  insurance: [150, 400],
  employee_benefits: [100, 600],
  repairs_maintenance: [150, 1500],
  purchases: [200, 2000],
  other: [100, 500],
};

function pickExpenseUnitPrice(groupCode: string, rng: Rng): string {
  const [lo, hi] = EXPENSE_AMOUNT_BY_GROUP[groupCode] ?? [100, 500];
  const cents = rng.int(lo * 100, hi * 100);
  return (cents / 100).toFixed(2);
}

/** Bills of the eight months, before the three fixed cases below. */
const MONTHLY_BILLS = 70;

type Supplier = {
  id: string;
  displayName: string;
  vat: string | null;
  countryCode: string;
};
type Category = { id: string; groupCode: string };

/** A day relative to `today`, as the date a document carries. */
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
const daysAgo = (today: Date, days: number): string =>
  isoDay(new Date(today.getTime() - days * 86_400_000));

function purchase(
  orgId: string,
  input: {
    supplier: Supplier | null;
    categoryId: string;
    issueDate: string;
    name: string;
    amount: string;
    taxRate: string;
  },
): NewDocument {
  const { supplier, name, amount, taxRate } = input;
  return {
    orgId,
    kind: "bill",
    origin: "manual",
    contactId: supplier?.id ?? null,
    counterpartyName: supplier?.displayName ?? null,
    counterpartyTaxId: supplier?.vat ?? null,
    issueDate: input.issueDate,
    categoryId: input.categoryId,
    currencyCode: "EUR",
    content: {
      mode: "computed",
      lines: toDocumentLines([
        {
          name,
          quantity: "1",
          unitPrice: amount,
          taxRate,
          taxCategory: "standard",
        },
      ]),
    },
  };
}

async function seedMonthlyBills(
  db: Db,
  orgId: string,
  suppliers: Supplier[],
  categories: Category[],
  { rng, today }: { rng: Rng; today: Date },
): Promise<void> {
  const firstMonth = new Date(today.getFullYear(), today.getMonth() - 7, 1);
  for (let i = 0; i < MONTHLY_BILLS; i++) {
    const month = firstMonth.getMonth() + rng.int(0, 7);
    const picked = new Date(firstMonth.getFullYear(), month, rng.int(1, 28));
    // Nothing is bought or paid in the future.
    const issueDate = isoDay(picked > today ? today : picked);
    const supplier = rng.chance(0.7) ? rng.pick(suppliers) : null;
    const category = rng.pick(categories);
    const amount = pickExpenseUnitPrice(category.groupCode, rng);
    const paid = rng.chance(0.7);
    const memo = rng.pick(EXPENSE_MEMOS);
    const document = purchase(orgId, {
      supplier,
      categoryId: category.id,
      issueDate,
      name: rng.pick(EXPENSE_MEMOS),
      amount,
      // GR suppliers charge 24%; others, and rows with none (payroll), 0%.
      taxRate: supplier?.countryCode === "GR" ? "24" : "0",
    });
    await createBill(db, {
      document: {
        ...document,
        number: supplier ? `TPY-${1000 + i}` : null,
        notes: memo,
      },
      // Nobody is owed a bill without a supplier: it was paid at once.
      paidOn: paid || !supplier ? issueDate : undefined,
    });
  }
}

/** A paid bill in dollars, an overdue one, and a supplier credit against it. */
async function seedSpecialCases(
  db: Db,
  orgId: string,
  suppliers: Supplier[],
  categoryId: string,
  today: Date,
): Promise<void> {
  const local = suppliers.find((s) => s.countryCode === "GR") ?? suppliers[0];
  const abroad = suppliers.find((s) => s.countryCode !== "GR") ?? suppliers[0];
  const of = (supplier: Supplier, days: number, amount: string, rate = "24") =>
    purchase(orgId, {
      supplier,
      categoryId,
      issueDate: daysAgo(today, days),
      name: EXPENSE_MEMOS[0],
      amount,
      taxRate: rate,
    });

  await createBill(db, {
    document: {
      ...of(abroad, 20, "240.00", "0"),
      number: "INV-2041",
      currencyCode: "USD",
      // Fixed: the demo never calls the rate service.
      exchangeRate: "0.92",
    },
    paidOn: daysAgo(today, 20),
  });
  const overdue = await createBill(db, {
    document: {
      ...of(local, 45, "480.00"),
      number: "TPY-2042",
      dueDate: daysAgo(today, 15),
    },
  });
  await db.transaction(async (tx) => {
    const credit = await createDocument(tx, {
      ...of(local, 30, "80.00"),
      kind: "supplier_credit",
      number: "PT-12",
    });
    await createDocumentLink(tx, {
      orgId,
      fromDocumentId: credit.id,
      toDocumentId: overdue.id,
      type: "credits",
      amount: credit.totals.payableTotal,
    });
  });
}

/** The demo's purchases, through the writers a person uses. */
export async function seedDemoPurchases(
  db: Db,
  orgId: string,
  suppliers: Supplier[],
  categories: Category[],
  given: { rng: Rng; today: Date },
): Promise<{ bills: number; supplierCredits: number }> {
  if (suppliers.length === 0) {
    throw new Error("The demo needs suppliers before it can seed bills");
  }
  if (categories.length === 0) {
    throw new Error(
      "The demo needs expense categories before it can seed bills",
    );
  }
  await seedMonthlyBills(db, orgId, suppliers, categories, given);
  await seedSpecialCases(db, orgId, suppliers, categories[0].id, given.today);
  return { bills: MONTHLY_BILLS + 2, supplierCredits: 1 };
}
