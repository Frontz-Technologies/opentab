import { createRequire } from "node:module";
import path from "node:path";
import type { Page } from "@playwright/test";
import { fillLineItem, pickFirstCategory } from "./helpers";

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
  if (!url) throw new Error("[e2e] no database url for the typed rows");
  return url;
}

export const TYPED = {
  number: "TYP-743-1",
  supplier: "Typed Check Supplier",
  taxId: "999000111",
};

/** Seeds one booked expense of the user's organisation with the number and supplier the spec types again. */
export async function seedBookedExpense(email: string): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    await sql`
      INSERT INTO expense (org_id, expense_number, supplier_invoice_number,
        expense_date, total, subtotal, tax_amount, contact_name,
        contact_vat_number, source)
      VALUES (${member.orgId}, 'E2E-TYP-OLD', ${TYPED.number}, CURRENT_DATE,
        '50.00', '50.00', '0.00', ${TYPED.supplier}, ${TYPED.taxId}, 'manual')`;
  } finally {
    await sql.end();
  }
}

/** Types the 50.00 expense of `TYPED` with this invoice number into the new expense form. */
export async function typeExpense(
  page: Page,
  number: string,
  taxId: string = TYPED.taxId,
  supplier: string = TYPED.supplier,
) {
  await page.getByPlaceholder("Select or type a supplier").fill(supplier);
  await page.getByPlaceholder("VAT / Tax ID").fill(taxId);
  await pickFirstCategory(page);
  await page
    .getByText("Supplier invoice #")
    .locator("..")
    .locator("input")
    .fill(number);
  await page.getByRole("button", { name: "Add item" }).click();
  await fillLineItem(page, { name: "Office supplies", qty: "1", price: "50" });
}

/** Seeds an expense of the same supplier and total as `typeExpense`, with no invoice number. */
export async function seedUnnumberedExpense(email: string): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    await sql`
      INSERT INTO expense (org_id, expense_number, supplier_invoice_number,
        expense_date, total, subtotal, tax_amount, contact_name,
        contact_vat_number, source)
      VALUES (${member.orgId}, 'E2E-TYP-NONUM', '', CURRENT_DATE,
        '50.00', '50.00', '0.00', ${TYPED.supplier}, ${TYPED.taxId}, 'manual')`;
  } finally {
    await sql.end();
  }
}
