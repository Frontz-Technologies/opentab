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
import { seedDemoPurchases } from "./populate-purchases";
import {
  DEMO_ORG,
  CLIENTS,
  SUPPLIERS,
  PRODUCTS,
  REVENUE_CURVE,
  INVOICE_NARRATIVES,
  type ClientSeed,
  type SupplierSeed,
  type ProductSeed,
} from "./data-pool";

const { contacts, products, expenseCategories } = schema;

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

export interface PopulateResult {
  contactCount: number;
  productCount: number;
  invoiceCount: number;
  creditNoteCount: number;
  quoteCount: number;
  billCount: number;
  supplierCreditCount: number;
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
    .where(eq(expenseCategories.orgId, orgId))
    // The same pick for the same seed.
    .orderBy(expenseCategories.code);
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
  const purchases = await seedDemoPurchases(
    db,
    orgId,
    insertedContacts.suppliers,
    categoryRows,
    { rng, today },
  );

  const result: PopulateResult = {
    contactCount:
      insertedContacts.clients.length + insertedContacts.suppliers.length,
    productCount: insertedProducts.length,
    invoiceCount: INVOICE_COUNT,
    creditNoteCount,
    quoteCount,
    billCount: purchases.bills,
    supplierCreditCount: purchases.supplierCredits,
  };

  await assertPopulateResult(db, orgId, result, [
    ...insertedContacts.clients,
    ...insertedContacts.suppliers,
  ]);

  return result;
}

const INVOICE_COUNT = 48;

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
  const billN = await countKind("bill");
  const supplierCreditN = await countKind("supplier_credit");
  if (billN !== expected.billCount)
    diffs.push(`bills: expected=${expected.billCount} actual=${billN}`);
  if (supplierCreditN !== expected.supplierCreditCount)
    diffs.push(
      `supplierCredits: expected=${expected.supplierCreditCount} actual=${supplierCreditN}`,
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
