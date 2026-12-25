import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { UNIT_CODES } from "@/lib/books";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let documentId: string;
let creditNoteId: string;
let position = 0;

type Row = Record<string, string | number | boolean | null>;

async function insert(table: string, row: Row): Promise<void> {
  const cols = Object.keys(row);
  const vals = cols.map((c) => sql`${row[c]}`);
  await db.execute(
    sql`insert into ${sql.raw(table)} (${sql.raw(cols.join(", "))}) values (${sql.join(vals, sql`, `)})`,
  );
}

async function expectRejected(
  table: string,
  row: Row,
  constraint: string,
): Promise<void> {
  let message = "";
  try {
    await insert(table, row);
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    message = `${err.message ?? ""} ${err.cause?.message ?? ""}`;
  }
  expect(message).toContain(constraint);
}

function lineRow(over: Row = {}): Row {
  position += 1;
  return {
    org_id: orgId,
    document_id: documentId,
    position,
    name: "x",
    quantity: 1,
    unit_price: 10,
    net_amount: 10,
    ...over,
  };
}

async function newLine(): Promise<string> {
  const row = lineRow();
  await insert("document_line", row);
  const res = await db.execute(
    sql`select id from document_line where document_id = ${documentId} and position = ${row.position as number}`,
  );
  return res.rows[0].id as string;
}

function taxRow(line: string, over: Row = {}): Row {
  return {
    org_id: orgId,
    document_id: documentId,
    line_id: line,
    tax_type: "vat",
    category_code: "S",
    rate: 24,
    base_amount: 10,
    amount: 2.4,
    exemption_reason_code: null,
    exemption_reason_text: null,
    ...over,
  };
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  const org = await db.execute(
    sql`insert into organisation (name, slug) values ('Org', 'org') returning id`,
  );
  orgId = org.rows[0].id as string;
  const contact = await db.execute(
    sql`insert into contact (org_id, display_name) values (${orgId}, 'C') returning id`,
  );
  const contactId = contact.rows[0].id as string;
  const doc = await db.execute(
    sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, '2026-01-01', 'EUR', 1, '380', 'INV-1') returning id`,
  );
  documentId = doc.rows[0].id as string;
  const credit = await db.execute(
    sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, reason) values ('computed', ${orgId}, 'credit_note', 'sale', 'manual', 'opentab', 'draft', ${contactId}, '2026-01-01', 'EUR', 1, '381', 'return') returning id`,
  );
  creditNoteId = credit.rows[0].id as string;
});

afterAll(async () => {
  await teardown();
});

const EU_132 = { exemption_reason_code: "VATEX-EU-132" };
const ZERO = { rate: 0, amount: 0 };
// Rule texts: https://docs.peppol.eu/poacc/billing/3.0/rules/ubl-tc434/ (EN 16931 business
// rules as published for Peppol BIS Billing 3.0); categories: .../codelist/UNCL5305/.
// Per category, the rate rule (-05), the zero tax amount rule (-09) and the exemption reason
// rule (-10) of BR-S, BR-Z, BR-E, BR-AE, BR-IC (K), BR-G, BR-O and BR-AF/BR-AG (L, M).

describe("document_line_tax constraints", () => {
  const CASES: [string, Row, string | null][] = [
    ["vat S at 24 without exemption", {}, null],
    ["vat Z at 0", { category_code: "Z", ...ZERO }, null],
    [
      "vat E at 0 with a code",
      { category_code: "E", ...ZERO, ...EU_132 },
      null,
    ],
    [
      "vat E at 0 with only text",
      { category_code: "E", ...ZERO, exemption_reason_text: "x" },
      null,
    ],
    [
      "vat AE at 0 with a code",
      { category_code: "AE", ...ZERO, ...EU_132 },
      null,
    ],
    [
      "vat K at 0 with a code",
      { category_code: "K", ...ZERO, ...EU_132 },
      null,
    ],
    [
      "vat G at 0 with a code",
      { category_code: "G", ...ZERO, ...EU_132 },
      null,
    ],
    [
      "vat O with no rate and a code",
      { category_code: "O", rate: null, amount: 0, ...EU_132 },
      null,
    ],
    ["vat L at 7", { category_code: "L", rate: 7, amount: 0.7 }, null],
    ["vat M at 0", { category_code: "M", ...ZERO }, null],
    [
      "withholding without a category",
      { tax_type: "withholding", category_code: null, rate: 20, amount: 20 },
      null,
    ],
    [
      "stamp duty",
      { tax_type: "stamp_duty", category_code: null, rate: 0, amount: 1 },
      null,
    ],
    ["vat S at 0", ZERO, "document_line_tax_vat_s"],
    ["vat S with no rate", { rate: null }, "document_line_tax_vat_s"],
    ["vat S with a code", EU_132, "document_line_tax_vat_s"],
    [
      "vat Z at 5",
      { category_code: "Z", rate: 5, amount: 0.5 },
      "document_line_tax_vat_z",
    ],
    [
      "vat Z at 0 with text",
      { category_code: "Z", ...ZERO, exemption_reason_text: "x" },
      "document_line_tax_vat_z",
    ],
    // An exempt line may wait for its reason: lib/books asks for it at issue.
    ["vat E at 0 without exemption", { category_code: "E", ...ZERO }, null],
    [
      "vat E at 5 with a code",
      { category_code: "E", rate: 5, amount: 0.5, ...EU_132 },
      "document_line_tax_vat_e",
    ],
    [
      "vat AE at 0 without exemption",
      { category_code: "AE", ...ZERO },
      "document_line_tax_vat_exempt",
    ],
    [
      "vat K at 0 without exemption",
      { category_code: "K", ...ZERO },
      "document_line_tax_vat_exempt",
    ],
    [
      "vat G at 0 without exemption",
      { category_code: "G", ...ZERO },
      "document_line_tax_vat_exempt",
    ],
    [
      "vat O with a rate",
      { category_code: "O", ...ZERO, ...EU_132 },
      "document_line_tax_vat_o",
    ],
    [
      "vat O with an amount",
      { category_code: "O", rate: null, amount: 1, ...EU_132 },
      "document_line_tax_vat_o",
    ],
    [
      "vat O without exemption",
      { category_code: "O", rate: null, amount: 0 },
      "document_line_tax_vat_o",
    ],
    [
      "vat L with no rate",
      { category_code: "L", rate: null, amount: 0 },
      "document_line_tax_vat_lm",
    ],
    [
      "vat without a category",
      { category_code: null },
      "document_line_tax_vat_category",
    ],
    [
      "an unknown tax type",
      { tax_type: "customs" },
      "document_line_tax_type_valid",
    ],
    [
      "a negative withholding amount",
      { tax_type: "withholding", category_code: null, rate: 20, amount: -1 },
      "document_line_tax_amount_nonneg",
    ],
    [
      "BR-Z-09: vat Z with an amount",
      { category_code: "Z", rate: 0, amount: 1 },
      "document_line_tax_vat_z",
    ],
    ...["E", "AE", "K", "G"].map((c): [string, Row, string] => [
      `BR-${{ E: "E", AE: "AE", K: "IC", G: "G" }[c]}-09: vat ${c} with an amount`,
      { category_code: c, rate: 0, amount: 1, ...EU_132 },
      c === "E" ? "document_line_tax_vat_e" : "document_line_tax_vat_exempt",
    ]),
    ...["AE", "K", "G", "O"].flatMap((c): [string, Row, string][] => {
      const over = c === "O" ? { rate: null, amount: 0 } : ZERO;
      const name =
        c === "O" ? "document_line_tax_vat_o" : "document_line_tax_vat_exempt";
      return [
        [
          `BR-${c === "K" ? "IC" : c}-10: vat ${c} with blank text`,
          { category_code: c, ...over, exemption_reason_text: "  " },
          name,
        ],
        [
          `BR-${c === "K" ? "IC" : c}-10: vat ${c} with blank code`,
          { category_code: c, ...over, exemption_reason_code: "" },
          name,
        ],
      ];
    }),
    ...["L", "M"].flatMap((c): [string, Row, string][] => [
      [
        `BR-${c === "L" ? "AF" : "AG"}-10: vat ${c} with a code`,
        { category_code: c, rate: 0, amount: 0, ...EU_132 },
        "document_line_tax_vat_lm",
      ],
      [
        `BR-${c === "L" ? "AF" : "AG"}-10: vat ${c} with text`,
        { category_code: c, rate: 0, amount: 0, exemption_reason_text: "x" },
        "document_line_tax_vat_lm",
      ],
    ]),
    [
      "vat S with blank text",
      { exemption_reason_text: "" },
      "document_line_tax_vat_s",
    ],
    [
      "a vat category outside UNCL5305 list",
      { category_code: "X", rate: 0, amount: 0 },
      "document_line_tax_vat_category",
    ],
    [
      "a lower case vat category",
      { category_code: "s" },
      "document_line_tax_vat_category",
    ],
    ["a NaN amount", { amount: "NaN" }, "document_line_tax_finite"],
    ["a NaN rate", { rate: "NaN" }, "document_line_tax_finite"],
    ["a NaN base amount", { base_amount: "NaN" }, "document_line_tax_finite"],
  ];

  it.each(CASES)("%s", async (_name, over, constraint) => {
    const row = taxRow(await newLine(), over);
    if (constraint === null) await insert("document_line_tax", row);
    else await expectRejected("document_line_tax", row, constraint);
  });

  it("keeps one vat row per line", async () => {
    const line = await newLine();
    await insert("document_line_tax", taxRow(line));
    await expectRejected(
      "document_line_tax",
      taxRow(line),
      "document_line_tax_one_vat_idx",
    );
    await insert(
      "document_line_tax",
      taxRow(line, {
        tax_type: "withholding",
        category_code: null,
        rate: 20,
        amount: 20,
      }),
    );
  });

  it("T-1: refuses a tax row whose line belongs to another document", async () => {
    const line = await newLine();
    await expectRejected(
      "document_line_tax",
      taxRow(line, { document_id: creditNoteId }),
      "document_line_tax_line_fk",
    );
  });

  it("T-2: deleting the lines of a 5,000-line document stays under 2 s", async () => {
    const doc = await db.execute(
      sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'bill', 'purchase', 'manual', 'external', 'booked', '2026-01-01', 'EUR', 1, '380', 'B-5000') returning id`,
    );
    const id = doc.rows[0].id as string;
    await db.execute(
      sql`insert into document_line (org_id, document_id, position, name, quantity, unit_price, net_amount) select ${orgId}, ${id}, g, 'x', 1, 10, 10 from generate_series(1, 5000) g`,
    );
    await db.execute(
      sql`insert into document_line_tax (org_id, document_id, line_id, tax_type, category_code, rate, base_amount, amount) select org_id, document_id, id, 'vat', 'S', 24, 10, 2.4 from document_line where document_id = ${id}`,
    );
    const started = performance.now();
    await db.execute(sql`delete from document_line where document_id = ${id}`);
    expect(performance.now() - started).toBeLessThan(2000);
    const left = await db.execute(
      sql`select count(*)::int as n from document_line_tax where document_id = ${id}`,
    );
    expect(left.rows[0].n).toBe(0);
  }, 60_000);

  it("has ten named checks", async () => {
    const res = await db.execute(
      sql`select count(*)::int as n from pg_constraint where conrelid = 'document_line_tax'::regclass and contype = 'c' and conname like 'document_line_tax_%'`,
    );
    expect(res.rows[0].n).toBe(10);
  });
});

describe("document_line, document_link, tax_rate", () => {
  it("rejects a non-positive quantity and a negative unit price", async () => {
    await expectRejected(
      "document_line",
      lineRow({ quantity: 0 }),
      "document_line_quantity_positive",
    );
    await expectRejected(
      "document_line",
      lineRow({ unit_price: -1 }),
      "document_line_unit_price_nonneg",
    );
  });

  it("T-7: refuses NaN in quantity, price and net amount", async () => {
    for (const col of ["quantity", "unit_price", "net_amount"]) {
      await expectRejected(
        "document_line",
        lineRow({ [col]: "NaN" }),
        "document_line_finite",
      );
    }
  });

  it("validates the unit code against lib/books", async () => {
    await expectRejected(
      "document_line",
      lineRow({ unit_code: "XXX" }),
      "document_line_unit_code_valid",
    );
    for (const unit of UNIT_CODES) {
      await insert("document_line", lineRow({ unit_code: unit }));
    }
  });

  it("keeps one position per document", async () => {
    const row = lineRow();
    await insert("document_line", row);
    await expectRejected(
      "document_line",
      { ...row, name: "y" },
      "document_line_position_idx",
    );
  });

  it("validates document links", async () => {
    const link = (over: Row): Row => ({
      org_id: orgId,
      from_document_id: creditNoteId,
      to_document_id: documentId,
      type: "credits",
      ...over,
    });
    await expectRejected(
      "document_link",
      link({ to_document_id: creditNoteId }),
      "document_link_not_self",
    );
    await expectRejected(
      "document_link",
      link({ type: "parent" }),
      "document_link_type_valid",
    );
    await insert("document_link", link({}));
    await expectRejected("document_link", link({}), "document_link_unique_idx");
  });

  it("T-4: an amount is only for a credits link and is positive", async () => {
    const other = await db.execute(
      sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'import', 'external', 'issued', '2026-01-01', 'EUR', 1, '380', 'INV-T4') returning id`,
    );
    const to = other.rows[0].id as string;
    const link = (over: Row): Row => ({
      org_id: orgId,
      from_document_id: creditNoteId,
      to_document_id: to,
      type: "credits",
      ...over,
    });
    for (const amount of [0, -1, "NaN"]) {
      await expectRejected(
        "document_link",
        link({ amount }),
        "document_link_amount_valid",
      );
    }
    await expectRejected(
      "document_link",
      link({ type: "debits", amount: 5 }),
      "document_link_amount_valid",
    );
    await expectRejected(
      "document_link",
      link({ type: "converted_from", amount: 5 }),
      "document_link_amount_valid",
    );
    await insert("document_link", link({ type: "debits" }));
    await insert("document_link", link({ amount: 12.5 }));
    const res = await db.execute(
      sql`select amount::text as amount from document_link where to_document_id = ${to} and type = 'credits'`,
    );
    expect(res.rows[0].amount).toBe("12.50");
  });

  it("keeps tax rates unique and ordered", async () => {
    const rate = (over: Row): Row => ({
      country_code: "GR",
      tax_type: "vat",
      category_code: "S",
      rate: 24,
      valid_from: "2016-06-01",
      source_url: "https://example.test",
      reviewed_on: "2026-12-24",
      label_key: "x",
      ...over,
    });
    await expectRejected("tax_rate", rate({}), "tax_rate_unique_idx");
    // T-7: a rate of no value (category O) is a duplicate of itself too.
    await insert("tax_rate", rate({ category_code: "O", rate: null }));
    await expectRejected(
      "tax_rate",
      rate({ category_code: "O", rate: null }),
      "tax_rate_unique_idx",
    );
    await expectRejected(
      "tax_rate",
      rate({ category_code: "Z", rate: "NaN" }),
      "tax_rate_finite",
    );
    await expectRejected(
      "tax_rate",
      rate({ category_code: "Z", valid_to: "2015-01-01" }),
      "tax_rate_valid_range",
    );
  });

  it("seeds vat rates that do not overlap", async () => {
    const res = await db.execute(
      sql`select country_code, tax_type, category_code, rate::text as rate, valid_from::text as valid_from, coalesce(valid_to::text, 'infinity') as valid_to, source_url from tax_rate`,
    );
    const rows = res.rows as Record<string, string>[];
    expect(rows.length).toBeGreaterThan(0);
    const groups = new Map<string, { from: string; to: string }[]>();
    for (const r of rows) {
      expect(r.tax_type).toBe("vat");
      expect(r.source_url.startsWith("https://")).toBe(true);
      const key = `${r.country_code}|${r.category_code}|${Number(r.rate)}`;
      groups.set(key, [
        ...(groups.get(key) ?? []),
        { from: r.valid_from, to: r.valid_to },
      ]);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => a.from.localeCompare(b.from));
      for (let i = 1; i < list.length; i += 1) {
        expect(list[i - 1].to < list[i].from).toBe(true);
      }
    }
  });
});
