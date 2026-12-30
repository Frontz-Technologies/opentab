import { createRequire } from "node:module";
import path from "node:path";
import { expect, test } from "./fixtures";
import { insertSale } from "./sale-document-rows";

const CARD_NUMBERS = {
  creditNote: "CN-CARD-1",
  cancelledRecord: "CANCEL-CARD-1",
};

// Inbox cards of sale credit notes: the number conflict links to its credit
// note, and a cancelled record with no target says what happened.
//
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
  if (!url) throw new Error("[e2e] no database url for the card rows");
  return url;
}

/**
 * Seeds the two inbox cards around the credit note: a number conflict that
 * names it (through `document_id`), and a cancelled record with no target.
 * Returns the source record ids.
 */
async function seedCardRecords(
  email: string,
  creditNoteId: string,
): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    const record = async (number: string, amount: string) => {
      const [row] = await sql`
        INSERT INTO inbound_document (org_id, country_code, kind, source,
          direction, external_ref, document_number, counterparty_name, amount,
          currency, issue_date, status)
        VALUES (${orgId}, 'GR', 'credit_note', 'mydata_transmitted', 'sale',
          ${`SEED-${number}`}, ${number}, 'Card Client', ${amount}, 'EUR',
          '2031-05-10', 1)
        RETURNING id`;
      return row.id as string;
    };
    const conflict = await record(CARD_NUMBERS.creditNote, "50.00");
    await sql`
      INSERT INTO document_flag (org_id, kind, document_id,
        inbound_document_id, detail_json)
      VALUES (${orgId}, 'number_conflict', ${creditNoteId}, ${conflict},
        ${sql.json({ documentAmount: "50.00", canonicalAmount: "60.00", reason: "values_differ" })})`;
    const cancelled = await record(CARD_NUMBERS.cancelledRecord, "10.00");
    await sql`
      INSERT INTO document_flag (org_id, kind, inbound_document_id)
      VALUES (${orgId}, 'cancelled_in_source', ${cancelled})`;
  } finally {
    await sql.end();
  }
}

test("a sale credit note card links to its credit note; a cancelled record says it booked nothing", async ({
  page,
  account,
  gotoReady,
}) => {
  // The sale side of the cards is a finished credit note in the document
  // tables; the source records around it are seeded here.
  const creditNoteId = await insertSale(account.email, {
    kind: "credit_note",
    number: CARD_NUMBERS.creditNote,
    status: "issued",
    issuer: "opentab",
    contactName: "Card Client",
    issueDate: "2031-05-10",
    totals: { net: "60.00", vat: "0.00", gross: "60.00", payable: "60.00" },
    lines: [
      {
        description: "Card line",
        quantity: "1",
        unitPrice: "60.00",
        net: "60.00",
        vatCategory: "Z",
        vatRate: "0",
        vat: "0.00",
      },
    ],
  });
  await seedCardRecords(account.email, creditNoteId);
  await gotoReady("/inbox");

  const cancelled = page
    .locator("li")
    .filter({ hasText: CARD_NUMBERS.cancelledRecord })
    .first();
  await expect(
    cancelled.getByText(
      "The tax office cancelled this record. Nothing was booked for it.",
    ),
  ).toBeVisible();

  await page.getByRole("link", { name: CARD_NUMBERS.creditNote }).click();
  await expect(page).toHaveURL(new RegExp(`/credit-notes/${creditNoteId}$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/inbox/);
});
