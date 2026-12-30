import { and, eq, inArray, sql } from "drizzle-orm";
import * as schema from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { addContactTaxFields } from "@/lib/contacts";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import { ensureCategoriesSeeded } from "@/lib/expenses/category-seed";
import { enqueueInTx } from "@/lib/jobs";
import { createRng, type Rng } from "./rng";
import {
  seedDocumentCreditNotes,
  seedDocumentInvoice,
  seedDocumentQuotes,
} from "./populate-documents";
import {
  DEMO_ORG,
  CLIENTS,
  SUPPLIERS,
  PRODUCTS,
  REVENUE_CURVE,
  INVOICE_NARRATIVES,
  EXPENSE_MEMOS,
  type ClientSeed,
  type SupplierSeed,
  type ProductSeed,
} from "./data-pool";

const {
  contacts,
  products,
  expenses,
  expenseItems,
  expenseCategories,
  invoiceSequences,
} = schema;

// Seed credit notes on a few PAID/SENT invoices so the P&L subtracts them.
// Three exercises list, detail, and CSV without negative-revenue noise.
const CREDIT_NOTE_COUNT = 3;

// GR VAT rates, local to the demo: the real runtime derives them per country
// provider.
const VAT_RATES: Record<string, string> = {
  standard: "24",
  reduced: "13",
  super_reduced: "6",
  zero_rated: "0",
  exempt: "0",
  reverse_charge: "0",
};

// Unit-aware ranges: a flat rng.int(1, 60) on €4,500 fixed-price items would
// inflate one line to €270K and wreck the dashboard P&L.
function pickInvoiceQty(unit: string, rng: Rng): number {
  switch (unit) {
    case "hour":
      return rng.int(8, 80); // ~a week to a couple months of work
    case "day":
      return rng.int(1, 10); // up to two work weeks
    case "unit":
      return rng.int(1, 5); // 1–5 workstations per resale order
    case "kg":
      return rng.int(1, 20);
    case "item":
    case "service":
    default:
      return 1; // fixed-bundle or monthly retainer — one unit per line
  }
}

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

export interface PopulateResult {
  contactCount: number;
  productCount: number;
  invoiceCount: number;
  creditNoteCount: number;
  quoteCount: number;
  expenseCount: number;
}

export async function populateOrgDemo(
  db: Db,
  orgId: string,
  seed = 0xdeadbeef,
): Promise<PopulateResult> {
  const rng = createRng(seed);
  const today = new Date();

  // Expense categories seed lazily on /expenses/* visits, so a fresh demo org
  // has none until this runs.
  await ensureCategoriesSeeded(orgId, DEMO_ORG.countryCode, db);

  const insertedContacts = await seedContacts(db, orgId, rng);
  const insertedProducts = await seedProducts(db, orgId);
  const categoryRows = await db
    .select({
      id: expenseCategories.id,
      code: expenseCategories.code,
      groupCode: expenseCategories.groupCode,
    })
    .from(expenseCategories)
    .where(eq(expenseCategories.orgId, orgId));
  await seedInvoices(
    db,
    orgId,
    insertedContacts.clients,
    insertedProducts,
    rng,
    today,
  );
  const creditNoteCount = await seedDocumentCreditNotes(
    db,
    orgId,
    rng,
    CREDIT_NOTE_COUNT,
    CREDIT_NOTE_REASONS,
  );
  const quoteCount = await seedDocumentQuotes(
    db,
    orgId,
    insertedContacts.clients,
    today,
  );
  await seedExpenses(
    db,
    orgId,
    insertedContacts.suppliers,
    categoryRows,
    rng,
    today,
  );

  const result: PopulateResult = {
    contactCount:
      insertedContacts.clients.length + insertedContacts.suppliers.length,
    productCount: insertedProducts.length,
    invoiceCount: INVOICE_COUNT,
    creditNoteCount,
    quoteCount,
    expenseCount: EXPENSE_COUNT,
  };

  await assertPopulateResult(db, orgId, result, [
    ...insertedContacts.clients,
    ...insertedContacts.suppliers,
  ]);

  return result;
}

const INVOICE_COUNT = 48;
const EXPENSE_COUNT = 70;

interface InsertedContact {
  id: string;
  displayName: string;
  email: string | null;
  vat: string | null;
  addressLine1: string | null;
  city: string | null;
  postalCode: string | null;
  countryCode: string;
  paymentTerms: number;
}

interface InsertedProduct {
  id: string;
  name: string;
  unitPrice: string;
  unit: string;
  taxCategory: string;
}

async function seedContacts(
  db: Db,
  orgId: string,
  _rng: Rng,
): Promise<{ clients: InsertedContact[]; suppliers: InsertedContact[] }> {
  const clients: InsertedContact[] = [];
  for (const c of CLIENTS) {
    const [row] = await db
      .insert(contacts)
      .values(clientRow(orgId, c))
      .returning();
    await addContactTaxFields(
      db,
      orgId,
      row.id,
      { vatNumber: c.vat },
      c.countryCode,
    );
    clients.push({
      id: row.id,
      displayName: row.displayName,
      email: row.email,
      vat: c.vat,
      addressLine1: row.addressLine1,
      city: row.city,
      postalCode: row.postalCode,
      countryCode: row.countryCode ?? c.countryCode,
      paymentTerms: c.paymentTerms,
    });
  }
  const suppliers: InsertedContact[] = [];
  for (const s of SUPPLIERS) {
    const [row] = await db
      .insert(contacts)
      .values(supplierRow(orgId, s))
      .returning();
    await addContactTaxFields(
      db,
      orgId,
      row.id,
      { vatNumber: s.vat },
      s.countryCode,
    );
    suppliers.push({
      id: row.id,
      displayName: row.displayName,
      email: row.email,
      vat: s.vat,
      addressLine1: null,
      city: null,
      postalCode: null,
      countryCode: row.countryCode ?? s.countryCode,
      paymentTerms: 30,
    });
  }
  return { clients, suppliers };
}

function clientRow(orgId: string, c: ClientSeed) {
  const displayName = c.company;
  return {
    orgId,
    type: "client" as const,
    classification: c.classification,
    company: c.company,
    firstName: c.firstName ?? null,
    lastName: c.lastName ?? null,
    displayName,
    email: c.email,
    phone: c.phone,
    vatValidated: c.vat !== null,
    countryCode: c.countryCode,
    addressLine1: c.addressLine1,
    city: c.city,
    postalCode: c.postalCode,
    defaultCurrency: "EUR",
    defaultPaymentTerms: c.paymentTerms,
  };
}

function supplierRow(orgId: string, s: SupplierSeed) {
  return {
    orgId,
    type: "supplier" as const,
    classification: s.classification,
    company: s.company,
    displayName: s.company,
    email: s.email,
    phone: s.phone,
    vatValidated: s.vat !== null,
    countryCode: s.countryCode,
    defaultCurrency: "EUR",
  };
}

async function seedProducts(db: Db, orgId: string): Promise<InsertedProduct[]> {
  const rows: InsertedProduct[] = [];
  for (const p of PRODUCTS) {
    const [r] = await db
      .insert(products)
      .values(productRow(orgId, p))
      .returning();
    rows.push({
      id: r.id,
      name: r.name,
      unitPrice: r.unitPrice,
      unit: r.unit,
      taxCategory: r.taxCategory,
    });
  }
  return rows;
}

function productRow(orgId: string, p: ProductSeed) {
  return {
    orgId,
    name: p.name,
    description: p.description,
    unitPrice: p.unitPrice,
    unit: p.unit,
    taxCategory: p.taxCategory,
    vatRate: VAT_RATES[p.taxCategory],
    active: true,
  };
}

async function seedInvoices(
  db: Db,
  orgId: string,
  clients: InsertedContact[],
  productRows: InsertedProduct[],
  rng: Rng,
  today: Date,
): Promise<void> {
  if (clients.length === 0) {
    throw new Error("The demo needs clients before it can seed invoices");
  }

  // Largest-remainder split of INVOICE_COUNT by REVENUE_CURVE weights:
  // Math.round drifts ±1 and the postcondition catches it.
  const totalWeight = REVENUE_CURVE.reduce((a, b) => a + b, 0);
  const raw = REVENUE_CURVE.map((w) => (w / totalWeight) * INVOICE_COUNT);
  const perMonth = raw.map((n) => Math.floor(n));
  const fracs = raw
    .map((n, i) => ({ i, frac: n - Math.floor(n) }))
    .sort((a, b) => b.frac - a.frac);
  let remaining = INVOICE_COUNT - perMonth.reduce((a, b) => a + b, 0);
  for (const { i } of fracs) {
    if (remaining <= 0) break;
    perMonth[i]++;
    remaining--;
  }

  for (let m = 0; m < perMonth.length; m++) {
    const monthDate = new Date(
      today.getFullYear(),
      today.getMonth() - (7 - m),
      1,
    );
    const daysInMonth = new Date(
      monthDate.getFullYear(),
      monthDate.getMonth() + 1,
      0,
    ).getDate();

    for (let i = 0; i < perMonth[m]; i++) {
      const client = rng.pick(clients);
      const day = rng.int(1, daysInMonth);
      const issueDate = new Date(
        monthDate.getFullYear(),
        monthDate.getMonth(),
        day,
      );
      const dueDate = new Date(issueDate);
      dueDate.setDate(dueDate.getDate() + (client.paymentTerms || 0));

      const lineCount = rng.int(1, 3);
      const chosen = rng.pickN(productRows, lineCount);
      // GR-domestic invoices use the product's VAT band; all others 0%. No
      // reverse-charge flag in the schema, so it's set by hand.
      const clientVatRate = client.countryCode === "GR" ? null : ("0" as const);
      const itemsInput = chosen.map((p) => {
        const qty = pickInvoiceQty(p.unit, rng);
        const taxRate = clientVatRate ?? VAT_RATES[p.taxCategory] ?? "24";
        const calc = calculateLineTotal({
          quantity: String(qty),
          unitPrice: p.unitPrice,
          taxRate,
          usesInclusiveTax: false,
        });
        return {
          productId: p.id,
          name: rng.pick(INVOICE_NARRATIVES) + " — " + p.name,
          description: null,
          quantity: String(qty),
          unitPrice: p.unitPrice,
          unit: p.unit,
          taxCategory: p.taxCategory,
          taxRate,
          taxAmount: calc.taxAmount,
          lineTotal: calc.lineTotal,
          netAmount: calc.netAmount,
        };
      });

      // Status distribution skewed by recency: older → more likely paid.
      const monthsOld = 7 - m;
      const statusRoll = rng.next();
      let status: 1 | 2 | 4 | 5;
      let partPaid = false;
      let sentAt: Date | null = null;
      let paidAt: Date | null = null;
      if (monthsOld >= 3) {
        if (statusRoll < 0.75) {
          status = 4; // paid
          sentAt = issueDate;
          paidAt = dueDate;
        } else if (statusRoll < 0.9) {
          status = 2; // sent, part paid
          partPaid = true;
          sentAt = issueDate;
        } else {
          status = 5; // cancelled
        }
      } else {
        if (statusRoll < 0.35) {
          status = 2; // sent
          sentAt = issueDate;
        } else if (statusRoll < 0.6) {
          status = 4; // paid (quick)
          sentAt = issueDate;
          paidAt = issueDate;
        } else {
          status = 1; // draft
        }
      }
      await seedDocumentInvoice(db, orgId, {
        contactId: client.id,
        lines: itemsInput,
        issueDate,
        dueDate,
        status,
        partPaid,
        sentAt,
        paidAt,
      });
    }
  }
}

const CREDIT_NOTE_REASONS = [
  "return",
  "correction",
  "discount",
  "other",
] as const;

async function seedExpenses(
  db: Db,
  orgId: string,
  suppliers: InsertedContact[],
  categories: { id: string; code: string; groupCode: string }[],
  rng: Rng,
  today: Date,
): Promise<void> {
  if (categories.length === 0) return;
  const firstMonth = new Date(today.getFullYear(), today.getMonth() - 7, 1);
  let number = 1;

  for (let i = 0; i < EXPENSE_COUNT; i++) {
    const monthOffset = rng.int(0, 7);
    const base = new Date(
      firstMonth.getFullYear(),
      firstMonth.getMonth() + monthOffset,
      1,
    );
    const day = rng.int(1, 28);
    const expenseDate = new Date(base.getFullYear(), base.getMonth(), day);
    const supplier =
      suppliers.length > 0 && rng.chance(0.7) ? rng.pick(suppliers) : null;
    const category = rng.pick(categories);
    const qty = "1";
    const unitPrice = pickExpenseUnitPrice(category.groupCode, rng);
    // GR-domestic suppliers are 24%; cross-border ones are 0%. Null suppliers
    // (payroll rows) are 0% — payroll is out of VAT scope.
    const taxRate = supplier?.countryCode === "GR" ? "24" : "0";
    const calc = calculateLineTotal({
      quantity: qty,
      unitPrice,
      taxRate,
      usesInclusiveTax: false,
    });

    const [exp] = await db
      .insert(expenses)
      .values({
        orgId,
        contactId: supplier?.id ?? null,
        categoryId: category.id,
        expenseNumber: `EXP-${String(number).padStart(4, "0")}`,
        expenseDate: toDateStr(expenseDate),
        paymentDate: rng.chance(0.7) ? toDateStr(expenseDate) : null,
        currencyCode: "EUR",
        subtotal: calc.netAmount,
        taxAmount: calc.taxAmount,
        total: calc.lineTotal,
        contactName: supplier?.displayName ?? null,
        contactVatNumber: supplier?.vat ?? null,
        description: rng.pick(EXPENSE_MEMOS),
        source: "manual",
      })
      .returning();

    await db.insert(expenseItems).values({
      expenseId: exp.id,
      sortOrder: 0,
      name: rng.pick(EXPENSE_MEMOS),
      quantity: qty,
      unitPrice,
      taxRate,
      taxAmount: calc.taxAmount,
      lineTotal: calc.lineTotal,
    });

    number++;
  }

  // Seed the expense next-number row so the first user-created expense
  // continues from EXP-<EXPENSE_COUNT+1> instead of colliding with EXP-0001.
  await db
    .insert(invoiceSequences)
    .values({ orgId, type: "expense", nextNumber: number, prefix: "EXP-" })
    .onConflictDoNothing();
}

function toDateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// Re-query each entity count by orgId and compare to populateOrgDemo's return
// value; catches silent skips that produce 0 rows.
async function assertPopulateResult(
  db: Db,
  orgId: string,
  expected: PopulateResult,
  seededContacts: { id: string }[],
): Promise<void> {
  const countKind = async (kind: string) =>
    (
      await db
        .select({ n: sql<number>`count(*)::int` })
        .from(schema.documents)
        .where(
          and(
            eq(schema.documents.orgId, orgId),
            eq(schema.documents.kind, kind),
          ),
        )
    )[0].n;
  // Only the contacts this run made: another session may add one meanwhile.
  const [contactRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(contacts)
    .where(
      inArray(
        contacts.id,
        seededContacts.map((c) => c.id),
      ),
    );
  const [productRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(products)
    .where(eq(products.orgId, orgId));
  const [expenseRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(expenses)
    .where(eq(expenses.orgId, orgId));

  const diffs: string[] = [];
  if (contactRow.n !== expected.contactCount)
    diffs.push(
      `contacts: expected=${expected.contactCount} actual=${contactRow.n}`,
    );
  if (productRow.n !== expected.productCount)
    diffs.push(
      `products: expected=${expected.productCount} actual=${productRow.n}`,
    );
  const invoiceN = await countKind("invoice");
  const creditN = await countKind("credit_note");
  const quoteN = await countKind("quote");
  if (invoiceN !== expected.invoiceCount)
    diffs.push(
      `invoices: expected=${expected.invoiceCount} actual=${invoiceN}`,
    );
  if (creditN !== expected.creditNoteCount)
    diffs.push(
      `creditNotes: expected=${expected.creditNoteCount} actual=${creditN}`,
    );
  if (quoteN !== expected.quoteCount)
    diffs.push(`quotes: expected=${expected.quoteCount} actual=${quoteN}`);
  if (expenseRow.n !== expected.expenseCount)
    diffs.push(
      `expenses: expected=${expected.expenseCount} actual=${expenseRow.n}`,
    );

  if (diffs.length > 0) {
    throw new Error(
      `populateOrgDemo postcondition failed for org ${orgId}: ${diffs.join("; ")}`,
    );
  }
}

export async function clearOrgData(
  db: Db,
  orgId: string,
): Promise<{ deleted: Record<string, number> }> {
  // Delete in reverse FK order. Keep organisation, memberships, preferences,
  // and AI settings so the demo org stays alive, empty of business records.
  const counts: Record<string, number> = {};

  // The files of the attachments below go to the worker, in this transaction.
  await queueAttachmentFiles(db, orgId);

  // proposals name records below (an MCP one has no thread), so they go first
  await db.delete(schema.proposals).where(eq(schema.proposals.orgId, orgId));
  // assistant chat threads quote the records below, so they go with them
  await db
    .delete(schema.aiChatThreads)
    .where(eq(schema.aiChatThreads.orgId, orgId));
  await db
    .delete(schema.accountantPackages)
    .where(eq(schema.accountantPackages.orgId, orgId));
  // what visitors did: the next visitor sees only the sample's own history
  await db.delete(schema.activities).where(eq(schema.activities.orgId, orgId));

  // source records and their dependents (flags reference expenses, documents
  // and inbound documents, so they go first)
  await db
    .delete(schema.documentFlags)
    .where(eq(schema.documentFlags.orgId, orgId));
  await db
    .delete(schema.inboundDocuments)
    .where(eq(schema.inboundDocuments.orgId, orgId));
  await db
    .delete(schema.connectorSyncStates)
    .where(eq(schema.connectorSyncStates.orgId, orgId));
  await db
    .delete(schema.mailboxAccounts)
    .where(eq(schema.mailboxAccounts.orgId, orgId));

  // expenses + line items + attachments
  await db.execute(sql`
    DELETE FROM ${schema.expenseItems}
    WHERE expense_id IN (SELECT id FROM ${schema.expenses} WHERE org_id = ${orgId})
  `);
  await db.execute(sql`
    DELETE FROM ${schema.expenseAttachments}
    WHERE expense_id IN (SELECT id FROM ${schema.expenses} WHERE org_id = ${orgId})
  `);
  const deletedExp = await db
    .delete(schema.expenses)
    .where(eq(schema.expenses.orgId, orgId));
  counts.expenses = (deletedExp as { rowCount?: number }).rowCount ?? 0;

  // Payments and their allocations, and attachments, name documents and files:
  // they go first. Fiscal periods and contact identifiers name nothing that stays.
  await db
    .delete(schema.paymentAllocations)
    .where(eq(schema.paymentAllocations.orgId, orgId));
  await db.delete(schema.payments).where(eq(schema.payments.orgId, orgId));
  await db
    .delete(schema.documentAttachments)
    .where(eq(schema.documentAttachments.orgId, orgId));
  await db.delete(schema.files).where(eq(schema.files.orgId, orgId));
  await db
    .delete(schema.fiscalPeriods)
    .where(eq(schema.fiscalPeriods.orgId, orgId));
  await db
    .delete(schema.contactIdentifiers)
    .where(eq(schema.contactIdentifiers.orgId, orgId));

  // Documents name a contact, a category and a series, so they go before
  // those; links, line taxes and lines go before the documents.
  await db
    .delete(schema.documentLinks)
    .where(eq(schema.documentLinks.orgId, orgId));
  await db
    .delete(schema.documentLineTaxes)
    .where(eq(schema.documentLineTaxes.orgId, orgId));
  await db
    .delete(schema.documentLines)
    .where(eq(schema.documentLines.orgId, orgId));
  const deletedDocuments = await db
    .delete(schema.documents)
    .where(eq(schema.documents.orgId, orgId));
  counts.documents = (deletedDocuments as { rowCount?: number }).rowCount ?? 0;
  await db
    .delete(schema.documentSeries)
    .where(eq(schema.documentSeries.orgId, orgId));

  // Products and contacts (leaf rows now that documents and expenses are gone).
  const deletedProducts = await db
    .delete(schema.products)
    .where(eq(schema.products.orgId, orgId));
  counts.products = (deletedProducts as { rowCount?: number }).rowCount ?? 0;
  const deletedContacts = await db
    .delete(schema.contacts)
    .where(eq(schema.contacts.orgId, orgId));
  counts.contacts = (deletedContacts as { rowCount?: number }).rowCount ?? 0;

  // The demo is what it was: the categories come back from the seed, and no
  // AI key or integration credential of a visitor stays.
  await db
    .delete(schema.expenseCategories)
    .where(eq(schema.expenseCategories.orgId, orgId));
  await db.delete(schema.aiSettings).where(eq(schema.aiSettings.orgId, orgId));
  await db
    .delete(schema.countryIntegrationCredentials)
    .where(eq(schema.countryIntegrationCredentials.orgId, orgId));

  // Reset invoice numbering so the next invoice starts at 1.
  await db
    .delete(schema.invoiceSequences)
    .where(eq(schema.invoiceSequences.orgId, orgId));

  return { deleted: counts };
}

/** Queues the stored files of every attachment and package that the clearing deletes. */
async function queueAttachmentFiles(db: Db, orgId: string): Promise<void> {
  const byOwner = new Map<string, string[]>();
  const add = (owner: string, path: string | null) => {
    if (!path) return;
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), path]);
  };
  const expenseFiles = await db
    .select({
      owner: schema.expenseAttachments.expenseId,
      path: schema.expenseAttachments.filePath,
    })
    .from(schema.expenseAttachments)
    .innerJoin(
      schema.expenses,
      eq(schema.expenses.id, schema.expenseAttachments.expenseId),
    )
    .where(eq(schema.expenses.orgId, orgId));
  const packageFiles = await db
    .select({
      owner: schema.accountantPackages.id,
      path: schema.accountantPackages.filePath,
    })
    .from(schema.accountantPackages)
    .where(eq(schema.accountantPackages.orgId, orgId));
  const storedFiles = await db
    .select({ owner: schema.files.id, path: schema.files.storageKey })
    .from(schema.files)
    .where(eq(schema.files.orgId, orgId));
  for (const row of [...expenseFiles, ...packageFiles, ...storedFiles]) {
    add(row.owner, row.path);
  }
  for (const [owner, filePaths] of byOwner) {
    await enqueueInTx(db, orgId, "delete-expense-files", {
      orgId,
      expenseId: owner,
      filePaths,
    });
  }
}
