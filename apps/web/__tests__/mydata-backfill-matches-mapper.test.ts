import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import { toSourceRecord } from "../lib/country/providers/gr/integrations/mydata/inbound/mapper";
import { purchaseInvoiceTypes } from "../lib/country/providers/gr/integrations/mydata/inbound/document-policy";
import type { ParsedInvoice } from "../lib/country/providers/gr/integrations/mydata/inbound/types";
import { normalizeTaxId } from "../lib/documents/normalize-number";
import { invoice } from "./helpers/mydata-sync-fixtures";

// The identity migration backfills old rows in SQL. This test runs the real
// migration file on old-shape rows and checks it against the mapper, which
// fills the same columns for new rows: both must agree on the same payloads.

type Direction = "received" | "transmitted";

type Case = {
  name: string;
  direction: Direction;
  mark: string;
  parsed: ParsedInvoice;
  /** The organisation's own country; the rows all store country_code GR. */
  orgCountry: string;
};

type Row = {
  external_ref: string;
  direction: string;
  source_uid: string | null;
  bare_number: string | null;
  withheld_amount: string | null;
  counterparty_tax_id: string | null;
  counterparty_name: string | null;
};

const specs: Array<{
  direction: Direction;
  type: string;
  issuerVat: string | null;
  issuerName: string;
  aa?: string;
  orgCountry?: string;
}> = [
  ...["1.1", "5.1", "11.1"].map((type) => ({
    direction: "received" as const,
    type,
    issuerVat: "EL 123456789",
    issuerName: `Issuer received ${type}`,
  })),
  ...[
    ...purchaseInvoiceTypes(),
    "1.1",
    "2.1",
    "11.1",
    "11.3",
    "5.1",
    "8.5",
  ].map((type) => ({
    direction: "transmitted" as const,
    type,
    issuerVat: "EL 123456789",
    issuerName: `Issuer transmitted ${type}`,
  })),
  {
    direction: "transmitted",
    type: "13.2",
    issuerVat: null,
    issuerName: "Issuer without VAT number",
  },
  {
    direction: "transmitted",
    type: "14.1",
    issuerVat: "EL 123456789",
    issuerName: "Name\tWith\nControl",
  },
  // JavaScript trim() removes Unicode whitespace; the backfill must as well.
  ...["ACME SA\u00a0", " ACME SA ", "\u3000ACME SA\ufeff"].map(
    (issuerName) => ({
      direction: "transmitted" as const,
      type: "13.1",
      issuerVat: "EL 123456789",
      issuerName,
      aa: "90 ",
    }),
  ),
  // An organisation whose country differs from the row's stored country_code:
  // the prefix stripped is the organisation's, as the mapper does.
  ...["DE 123456789", "EL 123456789"].map((issuerVat) => ({
    direction: "transmitted" as const,
    type: "13.1",
    issuerVat,
    issuerName: "German org supplier",
    orgCountry: "DE",
  })),
];

const cases: Case[] = specs.map((spec, index) => {
  const mark = `1000000${index}`;
  const parsed = {
    ...invoice(mark, {
      type: spec.type,
      aa: spec.aa ?? `7${index}`,
      series: "A",
      issuerVat: spec.issuerVat,
      issuerName: spec.issuerName,
      counterpartVat: "987654321",
      counterpartName: `Client ${index}`,
      summary: { totalWithheldAmount: index % 2 ? "3.50" : "0.00" },
    }),
    uid: `UID-${mark}`,
  };
  return {
    name: `${spec.direction} ${spec.type} #${index}`,
    direction: spec.direction,
    mark,
    parsed,
    orgCountry: spec.orgCountry ?? "GR",
  };
});

const quote = (value: string | null | undefined): string =>
  value === null || value === undefined
    ? "NULL"
    : `'${value.replace(/'/g, "''")}'`;

describe("identity backfill agrees with the mapper", () => {
  let teardown: () => Promise<void>;
  const rows = new Map<string, Row>();

  beforeAll(async () => {
    const test = await createTestDb();
    const db = test.db;
    teardown = test.teardown;

    const orgs = new Map<string, string>();
    for (const countryCode of ["GR", "DE"]) {
      const [org] = await db
        .insert(organisations)
        .values({
          name: `Org ${countryCode}`,
          slug: `org-${countryCode}-matches-mapper`,
          countryCode,
        })
        .returning();
      orgs.set(countryCode, org!.id);
    }

    await db.execute(
      sql.raw(
        "ALTER TABLE inbound_document DROP COLUMN source_uid, DROP COLUMN withheld_amount, DROP COLUMN bare_number, DROP COLUMN direction",
      ),
    );

    for (const c of cases) {
      // What the old mapper stored: the issuer of a received document, the
      // counterpart of a transmitted one (the business itself for a purchase).
      const party =
        c.direction === "received" ? c.parsed.issuer : c.parsed.counterpart;
      const taxId = party?.vatNumber
        ? normalizeTaxId(party.vatNumber, c.orgCountry)
        : null;
      await db.execute(
        sql.raw(
          `INSERT INTO inbound_document (org_id, country_code, kind, source, external_ref, counterparty_tax_id, counterparty_name, raw_payload_json) VALUES ('${orgs.get(c.orgCountry)}', 'GR', 'invoice', 'mydata_${c.direction}', '${c.mark}', ${quote(taxId)}, ${quote(party?.name)}, ${quote(JSON.stringify(c.parsed))}::jsonb)`,
        ),
      );
    }

    const migration = readFileSync(
      join(
        __dirname,
        "../../../packages/db/migrations/20261216172348_melted_shiver_man.sql",
      ),
      "utf8",
    );
    for (const statement of migration.split("--> statement-breakpoint")) {
      if (statement.trim() !== "") await db.execute(sql.raw(statement.trim()));
    }

    const result = await db.execute(
      sql.raw(
        "SELECT external_ref, direction, source_uid, bare_number, withheld_amount::text AS withheld_amount, counterparty_tax_id, counterparty_name FROM inbound_document",
      ),
    );
    for (const row of result.rows as Row[]) rows.set(row.external_ref, row);
  });

  afterAll(async () => {
    await teardown();
  });

  it.each(cases)("$name", (c) => {
    const rec = toSourceRecord(c.parsed, c.direction);
    const row = rows.get(c.mark)!;
    expect(row.direction).toBe(rec.direction);
    expect(row.source_uid).toBe(rec.sourceUid);
    expect(row.bare_number).toBe(rec.bareNumber);
    expect(Number(row.withheld_amount)).toBe(Number(rec.withheldAmount));
    expect(row.counterparty_name).toBe(rec.counterpartyName);
    expect(row.counterparty_tax_id).toBe(
      rec.counterpartyTaxId === null
        ? null
        : normalizeTaxId(rec.counterpartyTaxId, c.orgCountry),
    );
  });

  it("strips the organisation's own prefix, not the row's country", () => {
    const de = cases.filter((c) => c.orgCountry === "DE");
    expect(de.map((c) => rows.get(c.mark)?.counterparty_tax_id)).toEqual([
      "123456789",
      "EL123456789",
    ]);
  });

  it("compares both directions", () => {
    const seen = new Set(cases.map((c) => rows.get(c.mark)?.direction));
    expect(seen).toEqual(new Set(["sale", "purchase"]));
  });
});
