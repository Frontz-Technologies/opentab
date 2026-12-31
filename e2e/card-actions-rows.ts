import { createRequire } from "node:module";
import path from "node:path";
import { seedItemFile } from "./item-file";
import { seedBills } from "./bills";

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

export const ACTION_CARDS = {
  mismatchNumber: "ACT-MISMATCH-1",
  saleNumber: "ACT-SALE-1",
  fileName: "act-card-record.pdf",
};

/**
 * Seeds two Inbox cards for the user's organisation: an amount mismatch
 * between the user's bill (100,00) and a received record (130,00), and a
 * possible duplicate of a sale record that has no number. Returns the bill id.
 */
export async function seedActionCards(email: string): Promise<string> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    const [billId] = seedBills({ orgId }, [
      {
        supplier: "Action Supplier",
        number: ACTION_CARDS.mismatchNumber,
        date: "2031-05-10",
        net: "80.65",
        vat: "19.35",
      },
    ]);
    const record = async (
      direction: string,
      source: string,
      number: string | null,
      amount: string,
    ) => {
      const fileId = await seedItemFile(sql, {
        orgId,
        name: ACTION_CARDS.fileName,
        storageKey: `${orgId}/sources/act-${direction}.pdf`,
        sha256: (direction === "sale" ? "b" : "a").repeat(64),
        stored: true,
      });
      const [row] = await sql`
        INSERT INTO inbox_item (org_id, kind, source,
          direction, external_ref, document_number, counterparty_name, amount,
          currency, issue_date, status, file_id)
        VALUES (${orgId}, ${direction === "sale" ? "invoice" : "bill"}, ${source}, ${direction},
          ${`SEED-ACT-${direction}`}, ${number}, 'Action Supplier', ${amount},
          'EUR', '2031-05-10', 1, ${fileId})
        RETURNING id`;
      return row.id;
    };
    const received = await record(
      "purchase",
      "mydata_received",
      ACTION_CARDS.mismatchNumber,
      "130.00",
    );
    await sql`
      INSERT INTO document_flag (org_id, kind, document_id,
        inbox_item_id, detail_json)
      VALUES (${orgId}, 'amount_mismatch', ${billId}, ${received},
        ${sql.json({ documentAmount: "130.00", canonicalAmount: "100.00", reason: "values_differ" })})`;
    const sale = await record(
      "sale",
      "mydata_transmitted",
      ACTION_CARDS.saleNumber,
      "40.00",
    );
    await sql`
      INSERT INTO document_flag (org_id, kind, inbox_item_id, detail_json)
      VALUES (${orgId}, 'possible_duplicate', ${sale},
        ${sql.json({ documentAmount: "40.00", canonicalAmount: null, reason: "number_missing" })})`;
    return billId;
  } finally {
    await sql.end();
  }
}
