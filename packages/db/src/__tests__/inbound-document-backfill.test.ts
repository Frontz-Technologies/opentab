// Runs the real migration file (the one that adds source_uid, withheld_amount,
// bare_number and direction) on an in-process PGlite database. The table is first
// put back into its old shape, old-shape rows are seeded, the migration runs
// statement by statement, and every backfilled column is asserted.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDb, type TestDatabase } from "../test-utils";
import { organisations } from "../schema/index";

type Payload = {
  type: string;
  uid?: string;
  aa?: string;
  withheld?: string;
  issuer?: { vatNumber?: string; name: string };
  counterpart?: { vatNumber?: string; name: string };
};

function payload(p: Payload): Record<string, unknown> {
  const out: Record<string, unknown> = { mark: "x" };
  if (p.uid !== undefined) out.uid = p.uid;
  if (p.issuer !== undefined) out.issuer = p.issuer;
  if (p.counterpart !== undefined) out.counterpart = p.counterpart;
  out.invoiceHeader = {
    series: "A",
    aa: p.aa,
    issueDate: "2026-03-10",
    invoiceType: p.type,
  };
  out.invoiceSummary = {
    totalWithheldAmount: p.withheld ?? "0.00",
    totalGrossValue: "124.00",
  };
  return out;
}

const MIGRATION = join(
  __dirname,
  "../../migrations/20261216214644_dapper_gabe_jones.sql",
);

const quote = (v: string | null | undefined) =>
  v === null || v === undefined ? "NULL" : `'${v.replace(/'/g, "''")}'`;

describe("inbound_document identity backfill migration", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgId: string;
  let byRef: Record<string, Record<string, unknown>> = {};

  async function seed(
    name: string,
    row: {
      source: string;
      payload: Record<string, unknown> | null;
      counterpartyTaxId?: string | null;
      counterpartyName?: string | null;
      documentNumber?: string | null;
    },
  ) {
    const json =
      row.payload === null
        ? "NULL"
        : `${quote(JSON.stringify(row.payload))}::jsonb`;
    await db.execute(
      sql.raw(
        `INSERT INTO inbound_document (org_id, country_code, kind, source, external_ref, document_number, counterparty_tax_id, counterparty_name, raw_payload_json) VALUES ('${orgId}', 'GR', 'invoice', '${row.source}', 'ref-${name}', ${quote(row.documentNumber)}, ${quote(row.counterpartyTaxId)}, ${quote(row.counterpartyName)}, ${json})`,
      ),
    );
  }

  const row = (name: string) => byRef[`ref-${name}`]!;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const [org] = await db
      .insert(organisations)
      .values({ name: "Org A", slug: "org-a-backfill", countryCode: "GR" })
      .returning();
    orgId = org.id;

    await db.execute(
      sql.raw(
        `ALTER TABLE inbound_document DROP COLUMN source_uid, DROP COLUMN withheld_amount, DROP COLUMN bare_number, DROP COLUMN direction`,
      ),
    );

    const supplier = { vatNumber: "EL123456789", name: "Supplier SA" };
    const own = { vatNumber: "999999999", name: "My Business" };
    const received = {
      source: "mydata_received",
      counterpartyTaxId: "123456789",
      counterpartyName: "Supplier SA",
    };
    // Old rows of a transmitted purchase hold the counterpart (the business).
    const oldPurchase = {
      source: "mydata_transmitted",
      counterpartyTaxId: "999999999",
      counterpartyName: "My Business",
    };
    const client = {
      source: "mydata_transmitted",
      counterpartyTaxId: "555555555",
      counterpartyName: "Client SA",
    };

    await seed("received-1.1", {
      ...received,
      payload: payload({
        type: "1.1",
        uid: "UID-R1",
        aa: "101",
        issuer: supplier,
      }),
    });
    await seed("received-credit-5.1", {
      ...received,
      payload: payload({
        type: "5.1",
        uid: "UID-R2",
        aa: "102",
        issuer: supplier,
      }),
    });
    await seed("received-withheld", {
      ...received,
      payload: payload({
        type: "1.1",
        uid: "UID-R3",
        aa: "103",
        withheld: "5.00",
        issuer: supplier,
      }),
    });
    await seed("tx-purchase-13.1", {
      ...oldPurchase,
      payload: payload({
        type: "13.1",
        uid: "UID-T1",
        aa: "201",
        issuer: { vatNumber: " gr 123 456 789", name: "Issuer\tSA\n" },
        counterpart: own,
      }),
    });
    for (const [i, type] of ["14.30", "16.1", "14.31", "13.31"].entries()) {
      await seed(`tx-purchase-${type}`, {
        ...oldPurchase,
        payload: payload({
          type,
          uid: `UID-P${i}`,
          aa: `21${i}`,
          issuer: { vatNumber: "EL111111111", name: `Issuer ${type}` },
          counterpart: own,
        }),
      });
    }
    await seed("tx-purchase-no-vat", {
      ...oldPurchase,
      payload: payload({
        type: "13.2",
        aa: "220",
        issuer: { name: "No Vat Issuer" },
        counterpart: own,
      }),
    });
    await seed("tx-sale-1.1", {
      ...client,
      payload: payload({
        type: "1.1",
        uid: "UID-S1",
        aa: "301",
        issuer: { vatNumber: "EL222222222", name: "My Business" },
        counterpart: { vatNumber: "555555555", name: "Client SA" },
      }),
    });
    await seed("tx-sale-11.1", {
      source: "mydata_transmitted",
      counterpartyTaxId: null,
      counterpartyName: null,
      payload: payload({
        type: "11.1",
        uid: "UID-S2",
        aa: "302",
        issuer: { vatNumber: "EL222222222", name: "My Business" },
      }),
    });
    await seed("tx-sale-credit-5.1", {
      ...client,
      payload: payload({
        type: "5.1",
        uid: "UID-S3",
        aa: "303",
        issuer: { vatNumber: "EL222222222", name: "My Business" },
        counterpart: { vatNumber: "555555555", name: "Client SA" },
      }),
    });
    await seed("mailbox-numbered", {
      source: "mailbox",
      documentNumber: "INV-2026/0042",
      payload: { mail: { date: "2026-03-01" }, read: { state: "done" } },
    });
    await seed("mailbox", {
      source: "mailbox",
      payload: { mail: { date: "2026-03-01" }, read: { state: "pending" } },
    });
    await seed("tx-null-payload", {
      source: "mydata_transmitted",
      payload: null,
    });

    const migration = readFileSync(MIGRATION, "utf8");
    for (const stmt of migration.split("--> statement-breakpoint")) {
      if (stmt.trim() !== "") await db.execute(sql.raw(stmt.trim()));
    }

    const res = await db.execute(
      sql.raw(
        `SELECT external_ref, direction, source_uid, bare_number, withheld_amount::text AS withheld_amount, counterparty_tax_id, counterparty_name FROM inbound_document`,
      ),
    );
    byRef = {};
    for (const r of res.rows) byRef[String(r.external_ref)] = r;
  });

  afterAll(async () => {
    await teardown();
  });

  it("backfills received rows as purchases and keeps their counterparty", () => {
    expect(row("received-1.1")).toMatchObject({
      direction: "purchase",
      source_uid: "UID-R1",
      bare_number: "101",
      withheld_amount: "0.00",
      counterparty_tax_id: "123456789",
      counterparty_name: "Supplier SA",
    });
    expect(row("received-credit-5.1")).toMatchObject({
      direction: "purchase",
      source_uid: "UID-R2",
      bare_number: "102",
    });
    expect(row("received-withheld")).toMatchObject({
      direction: "purchase",
      withheld_amount: "5.00",
    });
  });

  it("backfills transmitted purchases with the issuer as counterparty", () => {
    expect(row("tx-purchase-13.1")).toMatchObject({
      direction: "purchase",
      source_uid: "UID-T1",
      bare_number: "201",
      counterparty_tax_id: "123456789",
      counterparty_name: "Issuer SA",
    });
    for (const type of ["14.30", "16.1", "14.31", "13.31"]) {
      expect(row(`tx-purchase-${type}`)).toMatchObject({
        direction: "purchase",
        counterparty_tax_id: "111111111",
        counterparty_name: `Issuer ${type}`,
      });
    }
    expect(row("tx-purchase-no-vat")).toMatchObject({
      direction: "purchase",
      source_uid: null,
      counterparty_tax_id: null,
      counterparty_name: "No Vat Issuer",
    });
  });

  it("backfills transmitted sales and leaves their counterparty", () => {
    expect(row("tx-sale-1.1")).toMatchObject({
      direction: "sale",
      source_uid: "UID-S1",
      bare_number: "301",
      counterparty_tax_id: "555555555",
      counterparty_name: "Client SA",
    });
    expect(row("tx-sale-11.1")).toMatchObject({
      direction: "sale",
      counterparty_tax_id: null,
      counterparty_name: null,
    });
    expect(row("tx-sale-credit-5.1")).toMatchObject({
      direction: "sale",
      counterparty_name: "Client SA",
    });
  });

  it("gives mail rows a purchase direction and reads nothing from a missing payload", () => {
    expect(row("mailbox")).toMatchObject({
      direction: "purchase",
      source_uid: null,
      bare_number: null,
      withheld_amount: null,
    });
    expect(row("tx-null-payload")).toMatchObject({
      direction: "sale",
      source_uid: null,
      bare_number: null,
      withheld_amount: null,
    });
  });

  it("sets a mail row's bare number from its document number, as a new mail row gets it", () => {
    expect(row("mailbox-numbered")).toMatchObject({
      direction: "purchase",
      bare_number: "INV-2026/0042",
    });
  });

  it("refuses a direction other than purchase or sale", async () => {
    const insert = db.execute(
      sql.raw(
        `INSERT INTO inbound_document (org_id, country_code, kind, source, external_ref, direction) VALUES ('${orgId}', 'GR', 'invoice', 'mailbox', 'ref-banana', 'banana')`,
      ),
    );
    // Drizzle wraps the driver error; the cause names the constraint.
    await expect(insert).rejects.toMatchObject({
      cause: {
        message: expect.stringContaining("inbound_document_direction_check"),
      },
    });
  });

  it("leaves direction NOT NULL with no default", async () => {
    await expect(
      db.execute(
        sql.raw(
          `INSERT INTO inbound_document (org_id, country_code, kind, source, external_ref) VALUES ('${orgId}', 'GR', 'invoice', 'mailbox', 'ref-no-direction')`,
        ),
      ),
    ).rejects.toThrow();
    const col = await db.execute(
      sql.raw(
        `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'inbound_document' AND column_name = 'direction'`,
      ),
    );
    expect(col.rows[0]).toMatchObject({
      is_nullable: "NO",
      column_default: null,
    });
  });
});
