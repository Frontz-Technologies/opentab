import { createRequire } from "node:module";
import path from "node:path";

// `postgres` belongs to packages/db, not the root; same loading as global-setup.
function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Local runs use the e2e database; CI sets only `DATABASE_URL`. */
function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e] no database url for the sale rows");
  return url;
}

/** One priced line of the document. */
type SaleLineRow = {
  description: string;
  quantity: string;
  unitPrice: string;
  net: string;
  /** EN 16931 category: S, Z, E, AE, K, G, O, L or M. */
  vatCategory: string;
  vatRate: string | null;
  vat: string;
};

/** One stored attempt at the tax authority; `status` is a submission status number (3 = CONFIRMED, 4 = FAILED). */
export type SaleSubmission = {
  status: number;
  externalId?: string | null;
  errorMessage?: string | null;
};

/** A finished sale. Every figure is given by the caller: nothing is computed here. */
export type SaleRow = {
  kind: "invoice" | "credit_note";
  number: string | null; // null only for a draft
  status: "draft" | "issued" | "void";
  issuer: "opentab" | "external";
  contactName: string; // each call makes its own contact with this name
  issueDate: string;
  dueDate?: string; // invoices only; a credit note keeps none
  totals: { net: string; vat: string; gross: string; payable: string };
  lines: SaleLineRow[];
  paid?: { amount: string; date: string }; // one payment of this amount, fully allocated to the document
  creditOf?: string; // id of the invoice this credit note credits (a 'credits' link)
  submissions?: SaleSubmission[]; // the attempts at the tax authority, oldest first
};

/** One row of a query result. */
type Row = Record<string, unknown>;

/** A postgres.js client, or a stand-in that runs the same queries on it. */
type Client = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]>;
  begin(fn: (tx: Client) => Promise<unknown>): Promise<unknown>;
};

/** The document row; the kind decides the type code, an external issuer needs the integration origin, a credit note a reason. */
async function insertDocument(
  sql: Client,
  orgId: string,
  sale: SaleRow,
  contactId: string,
): Promise<string> {
  const external = sale.issuer === "external";
  const [doc] = await sql`
    insert into document
      (org_id, kind, direction, type_code, origin, integration, issuer,
       status, number, contact_id, counterparty_name, issue_date, due_date,
       currency_code, exchange_rate, amounts_mode, line_net_total,
       tax_exclusive_total, vat_total, tax_inclusive_total, payable_total,
       paid_total, issued_at, reason, number_key)
    values
      (${orgId}, ${sale.kind}, 'sale',
       ${sale.kind === "invoice" ? "380" : "381"},
       ${external ? "integration" : "manual"},
       ${external ? "mydata" : null}, ${sale.issuer}, ${sale.status},
       ${sale.number}, ${contactId}, ${sale.contactName},
       ${sale.issueDate},
       ${sale.kind === "invoice" ? (sale.dueDate ?? null) : null},
       'EUR', '1', 'recorded',
       ${sale.totals.net}, ${sale.totals.net}, ${sale.totals.vat},
       ${sale.totals.gross}, ${sale.totals.payable},
       ${sale.paid?.amount ?? "0.00"},
       ${sale.status === "issued" ? new Date().toISOString() : null},
       ${sale.kind === "credit_note" ? "return" : null}, ${sale.number})
    returning id`;
  return doc.id as string;
}

/** One line with its VAT row; positions follow the order given. */
async function insertLines(
  sql: Client,
  orgId: string,
  docId: string,
  lines: SaleLineRow[],
): Promise<void> {
  for (const [i, line] of lines.entries()) {
    const [row] = await sql`
      insert into document_line
        (org_id, document_id, position, name, quantity, unit_price,
         net_amount)
      values (${orgId}, ${docId}, ${i + 1}, ${line.description},
        ${line.quantity}, ${line.unitPrice}, ${line.net})
      returning id`;
    await sql`
      insert into document_line_tax
        (org_id, document_id, line_id, tax_type, category_code, rate,
         base_amount, amount)
      values (${orgId}, ${docId}, ${row.id}, 'vat', ${line.vatCategory},
        ${line.vatRate}, ${line.net}, ${line.vat})`;
  }
}

/** One payment of the amount, fully allocated to the document. */
async function insertPayment(
  sql: Client,
  orgId: string,
  docId: string,
  contactId: string,
  paid: { amount: string; date: string },
): Promise<void> {
  const [payment] = await sql`
    insert into payment
      (org_id, direction, paid_on, amount, currency_code, exchange_rate,
       contact_id, origin)
    values (${orgId}, 'in', ${paid.date}, ${paid.amount}, 'EUR', '1',
      ${contactId}, 'manual')
    returning id`;
  await sql`
    insert into payment_allocation
      (org_id, payment_id, document_id, amount)
    values (${orgId}, ${payment.id}, ${docId}, ${paid.amount})`;
}

/** The 'credits' link of the credit note to the invoice it credits. */
async function insertCreditLink(
  sql: Client,
  orgId: string,
  docId: string,
  creditOf: string,
  amount: string,
): Promise<void> {
  await sql`
    insert into document_link
      (org_id, from_document_id, to_document_id, type, amount)
    values (${orgId}, ${docId}, ${creditOf}, 'credits', ${amount})`;
}

/** One row per attempt at the tax authority, in the order given. */
async function insertSubmissions(
  sql: Client,
  orgId: string,
  docId: string,
  submissions: SaleSubmission[],
): Promise<void> {
  for (const s of submissions) {
    await sql`
      insert into country_integration_submission
        (org_id, country_code, kind, document_id, status, external_id,
         error_message, submitted_at)
      values (${orgId}, 'GR', 'mydata', ${docId}, ${s.status},
        ${s.externalId ?? null}, ${s.errorMessage ?? null}, now())`;
  }
}

/** All inserts in one transaction; returns the document id. */
async function insertSaleRows(
  sql: Client,
  email: string,
  sale: SaleRow,
): Promise<string> {
  return (await sql.begin(async (sql) => {
    const [member] = await sql`
      select m.org_id as "orgId"
      from "user" u join org_membership m on m.user_id = u.id
      where u.email = ${email}`;
    if (!member) throw new Error("[e2e] test user has no organisation");
    const orgId = member.orgId as string;
    const [contact] = await sql`
      insert into contact (org_id, display_name)
      values (${orgId}, ${sale.contactName}) returning id`;
    const contactId = contact.id as string;
    const docId = await insertDocument(sql, orgId, sale, contactId);
    await insertLines(sql, orgId, docId, sale.lines);
    if (sale.paid) {
      await insertPayment(sql, orgId, docId, contactId, sale.paid);
    }
    if (sale.creditOf) {
      await insertCreditLink(
        sql,
        orgId,
        docId,
        sale.creditOf,
        sale.totals.payable,
      );
    }
    if (sale.submissions?.length) {
      await insertSubmissions(sql, orgId, docId, sale.submissions);
    }
    return docId;
  })) as string;
}

/**
 * Inserts a finished sale (invoice or credit note) for the user's
 * organisation, as rows of the document tables. Returns the document id.
 */
export async function insertSale(
  email: string,
  sale: SaleRow,
): Promise<string> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    return await insertSaleRows(sql, email, sale);
  } finally {
    await sql.end();
  }
}
