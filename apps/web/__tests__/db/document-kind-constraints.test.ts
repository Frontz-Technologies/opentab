// AC-1: for every kind, a row missing a required column or carrying a forbidden one is rejected.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  DIRECTION,
  KIND_STATUSES,
  KINDS,
  TYPE_CODE,
  type Kind,
} from "@/lib/books";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let contactId: string;
let seriesId: string;
let categoryId: string;

type Row = Record<string, string | number | boolean | null>;

const BASE: Record<Kind, Row> = {
  invoice: { status: "issued", number: "INV-1" },
  credit_note: { status: "issued", number: "CN-1", reason: "return" },
  debit_note: { status: "issued", number: "DN-1" },
  proforma: { status: "issued", number: "PF-1" },
  quote: { status: "draft", number: "Q-1", valid_until: "2026-02-01" },
  bill: { status: "booked", number: "S-1", issuer: "external" },
  supplier_credit: { status: "booked", issuer: "external" },
};

function validDocument(kind: Kind, over: Row = {}): Row {
  const sale = DIRECTION[kind] === "sale";
  const row: Row = {
    org_id: orgId,
    kind,
    direction: DIRECTION[kind],
    type_code: TYPE_CODE[kind],
    origin: "manual",
    issuer: "opentab",
    contact_id: sale ? contactId : null,
    issue_date: "2026-01-01",
    currency_code: "EUR",
    exchange_rate: 1,
    amounts_mode: "computed",
    ...BASE[kind],
    ...over,
  };
  return { number_key: row.number ?? null, ...row };
}

async function insert(table: string, row: Row): Promise<void> {
  const cols = Object.keys(row);
  const vals = cols.map((c) => sql`${row[c]}`);
  await db.execute(
    sql`insert into ${sql.raw(table)} (${sql.raw(cols.join(", "))}) values (${sql.join(vals, sql`, `)})`,
  );
}

async function expectRejected(row: Row, constraint: string): Promise<void> {
  let message = "";
  try {
    await insert("document", row);
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    message = `${err.message ?? ""} ${err.cause?.message ?? ""}`;
  }
  expect(message).toContain(constraint);
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  const org = await db.execute(
    sql`insert into organisation (name, slug, default_currency, country_code, time_zone) values ('Org', 'org', 'EUR', 'CH', 'UTC') returning id`,
  );
  orgId = org.rows[0].id as string;
  const contact = await db.execute(
    sql`insert into contact (org_id, display_name) values (${orgId}, 'C') returning id`,
  );
  contactId = contact.rows[0].id as string;
  const series = await db.execute(
    sql`insert into document_series (org_id, kind, prefix) values (${orgId}, 'invoice', 'INV-') returning id`,
  );
  seriesId = series.rows[0].id as string;
  const cat = await db.execute(
    sql`insert into expense_category (org_id, group_code, code, name) values (${orgId}, 'rent', 'rent', 'Rent') returning id`,
  );
  categoryId = cat.rows[0].id as string;
});

afterAll(async () => {
  await teardown();
});

describe("document kind constraints", () => {
  it.each(KINDS)("accepts one valid %s", async (kind) => {
    await expect(
      insert("document", validDocument(kind)),
    ).resolves.toBeUndefined();
  });

  it.each(KINDS)("%s: statuses match lib/books", async (kind) => {
    for (const status of KIND_STATUSES[kind]) {
      const row = validDocument(kind, { status, number: `${kind}-${status}` });
      await insert("document", row);
    }
    await expectRejected(
      validDocument(kind, { status: "nonsense" }),
      "document_status_valid",
    );
  });

  it.each(KINDS)(
    "%s: direction and type code follow the kind",
    async (kind) => {
      const other = DIRECTION[kind] === "sale" ? "purchase" : "sale";
      await expectRejected(
        validDocument(kind, { direction: other }),
        "document_direction_matches_kind",
      );
      await expectRejected(
        validDocument(kind, { type_code: "999" }),
        `document_${kind}_shape`,
      );
    },
  );

  it("rejects an unknown kind", async () => {
    await expectRejected(
      validDocument("invoice", { kind: "receipt" }),
      "document_kind_valid",
    );
  });

  const CASES: [string, Kind, Row, string][] = [
    ["due date on a quote", "quote", { due_date: "2026-02-01" }, "quote"],
    [
      "due date on a proforma",
      "proforma",
      { due_date: "2026-02-01" },
      "proforma",
    ],
    [
      "due date on a credit note",
      "credit_note",
      { due_date: "2026-02-01" },
      "credit_note",
    ],
    [
      "due date on a supplier credit",
      "supplier_credit",
      { due_date: "2026-02-01" },
      "supplier_credit",
    ],
    ["quote without valid until", "quote", { valid_until: null }, "quote"],
    [
      "valid until on an invoice",
      "invoice",
      { valid_until: "2026-02-01" },
      "invoice",
    ],
    ["valid until on a bill", "bill", { valid_until: "2026-02-01" }, "bill"],
    ["quote without number", "quote", { number: null }, "quote"],
    ["issued invoice without number", "invoice", { number: null }, "invoice"],
    [
      "issued credit note without number",
      "credit_note",
      { number: null },
      "credit_note",
    ],
    [
      "credit note without reason",
      "credit_note",
      { reason: null },
      "credit_note",
    ],
    ["reason on an invoice", "invoice", { reason: "other" }, "invoice"],
    ["reason note on a quote", "quote", { reason_note: "x" }, "quote"],
    [
      "category on an invoice",
      "invoice",
      { category_id: "CATEGORY" },
      "invoice",
    ],
    [
      "sale document of OpenTab without contact",
      "invoice",
      { contact_id: null },
      "invoice",
    ],
    ["bill issued by OpenTab", "bill", { issuer: "opentab" }, "bill"],
    [
      "supplier credit issued by OpenTab",
      "supplier_credit",
      { issuer: "opentab" },
      "supplier_credit",
    ],
  ];
  it.each(CASES)("rejects %s", async (_n, kind, over, shape) => {
    const row = { ...over };
    if (row.category_id === "CATEGORY") row.category_id = categoryId;
    await expectRejected(validDocument(kind, row), `document_${shape}_shape`);
  });

  it("allows a contact-less external sale and a categorised bill", async () => {
    await expect(
      insert(
        "document",
        validDocument("invoice", {
          issuer: "external",
          origin: "mailbox",
          contact_id: null,
          number: "EXT-1",
        }),
      ),
    ).resolves.toBeUndefined();
    await expect(
      insert(
        "document",
        validDocument("bill", { category_id: categoryId, number: "B-9" }),
      ),
    ).resolves.toBeUndefined();
  });

  it("rejects a series on an external document", async () => {
    await expectRejected(
      validDocument("invoice", {
        issuer: "external",
        series_id: seriesId,
        number: "EXT-2",
      }),
      "document_series_issuer",
    );
  });

  it("ties the integration slug to the integration origin", async () => {
    await expectRejected(
      validDocument("invoice", {
        issuer: "external",
        origin: "integration",
        number: "I-1",
      }),
      "document_origin_integration",
    );
    await expectRejected(
      validDocument("invoice", { integration: "mydata", number: "I-2" }),
      "document_origin_integration",
    );
    await insert(
      "document",
      validDocument("invoice", {
        issuer: "external",
        origin: "integration",
        integration: "mydata",
        number: "I-3",
      }),
    );
  });

  it("keeps integration and mailbox documents external", async () => {
    await expectRejected(
      validDocument("invoice", { origin: "mailbox", number: "M-1" }),
      "document_issuer_origin",
    );
  });

  it("rejects an unknown origin, issuer and reason", async () => {
    await expectRejected(
      validDocument("invoice", { origin: "fax", issuer: "external" }),
      "document_origin_valid",
    );
    await expectRejected(
      validDocument("invoice", { issuer: "x" }),
      "document_issuer_valid",
    );
    await expectRejected(
      validDocument("credit_note", { reason: "because" }),
      "document_reason_valid",
    );
  });

  it("soft-deletes drafts only", async () => {
    await expectRejected(
      validDocument("invoice", {
        deleted_at: "2026-01-02T00:00:00Z",
        number: "D-1",
      }),
      "document_deleted_draft_only",
    );
    await insert(
      "document",
      validDocument("invoice", {
        status: "draft",
        number: null,
        deleted_at: "2026-01-02T00:00:00Z",
      }),
    );
  });

  it("numbers sale documents once per kind, except a voided external one", async () => {
    await insert("document", validDocument("invoice", { number: "U-1" }));
    await expectRejected(
      validDocument("invoice", { number: "U-1" }),
      "document_org_kind_number_idx",
    );
    const ext = {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
      number: "U-2",
    };
    await insert(
      "document",
      validDocument("invoice", { ...ext, status: "void" }),
    );
    await insert(
      "document",
      validDocument("invoice", { ...ext, status: "issued" }),
    );
    await insert("document", validDocument("bill", { number: "U-1" }));
    await insert("document", validDocument("bill", { number: "U-1" }));
  });

  it("keeps the totals consistent", async () => {
    const sums: [string, Row][] = [
      [
        "document_tax_inclusive_sum",
        {
          tax_exclusive_total: 10,
          vat_total: 2,
          tax_inclusive_total: 13,
          payable_total: 13,
        },
      ],
      [
        "document_payable_sum",
        {
          tax_exclusive_total: 10,
          vat_total: 2,
          tax_inclusive_total: 12,
          payable_total: 13,
        },
      ],
      [
        "document_paid_within_payable",
        {
          tax_exclusive_total: 10,
          tax_inclusive_total: 10,
          payable_total: 10,
          paid_total: 11,
        },
      ],
      [
        "document_totals_nonneg",
        {
          withholding_total: -1,
          tax_exclusive_total: 10,
          tax_inclusive_total: 10,
          payable_total: 11,
        },
      ],
      ["document_exchange_rate_positive", { exchange_rate: 0 }],
    ];
    for (const [name, over] of sums) {
      await expectRejected(
        validDocument("invoice", { number: `T-${name}`, ...over }),
        name,
      );
    }
    await insert(
      "document",
      validDocument("invoice", {
        number: "T-ok",
        line_net_total: 100,
        tax_exclusive_total: 100,
        vat_total: 24,
        tax_inclusive_total: 124,
        withholding_total: 20,
        payable_total: 104,
        paid_total: 104,
      }),
    );
  });

  it("T-7: refuses NaN in the amounts and the exchange rate", async () => {
    for (const col of [
      "exchange_rate",
      "line_net_total",
      "vat_total",
      "paid_total",
    ]) {
      await expectRejected(
        validDocument("invoice", { number: "NAN-1", [col]: "NaN" }),
        "document_finite",
      );
    }
  });

  it("T-7: refuses a blank number", async () => {
    for (const number of ["", "   "]) {
      await expectRejected(
        validDocument("invoice", { number }),
        "document_number_not_blank",
      );
    }
  });

  it("T-7: needs a currency of three capital letters", async () => {
    for (const code of ["eur", "Eur", "EU", "E1R", "EU "]) {
      await expectRejected(
        validDocument("invoice", { number: "CUR-1", currency_code: code }),
        "document_currency_format",
      );
    }
    await insert("document", validDocument("invoice", { number: "CUR-OK" }));
  });

  it("T-7: a series belongs to the kind of its document", async () => {
    await expectRejected(
      validDocument("credit_note", { number: "CN-S", series_id: seriesId }),
      "document_series_fk",
    );
    await insert(
      "document",
      validDocument("invoice", { number: "INV-S", series_id: seriesId }),
    );
  });

  it("T-7: a series has a sale kind", async () => {
    for (const kind of ["bill", "supplier_credit", "nonsense"]) {
      let message = "";
      try {
        await insert("document_series", {
          org_id: orgId,
          kind,
          prefix: "X-",
        });
      } catch (e) {
        const err = e as { cause?: { message?: string } };
        message = err.cause?.message ?? "";
      }
      expect(message).toContain("document_series_kind_valid");
    }
  });

  it("T-7: indexes the series and the category of a document", async () => {
    const res = await db.execute(
      sql`select indexname from pg_indexes where tablename = 'document'`,
    );
    const names = res.rows.map((r) => r.indexname);
    expect(names).toContain("document_org_series_idx");
    expect(names).toContain("document_org_category_idx");
  });

  it("R-1: amounts_mode is required and is computed or recorded", async () => {
    const row = validDocument("invoice", { number: "AM-1" });
    delete row.amounts_mode;
    await expectRejected(row, "amounts_mode");
    await expectRejected(
      validDocument("invoice", { number: "AM-2", amounts_mode: "guess" }),
      "document_amounts_mode_valid",
    );
    for (const mode of ["computed", "recorded"]) {
      await insert(
        "document",
        validDocument("invoice", {
          number: `AM-ok-${mode}`,
          amounts_mode: mode,
        }),
      );
    }
  });

  it("keeps a number and its key together", async () => {
    await expectRejected(
      validDocument("invoice", { number: "K-1", number_key: null }),
      "document_number_has_key",
    );
    await expectRejected(
      validDocument("quote", { number: null, number_key: "K1" }),
      "document_number_has_key",
    );
  });

  it("has no default currency on the document", async () => {
    await expect(
      db.execute(
        sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, issue_date, exchange_rate) values ('computed', ${orgId}, 'bill', 'purchase', 'manual', 'external', 'booked', '2026-01-01', 1)`,
      ),
    ).rejects.toThrow();
  });

  it("has one named check per kind and per rule", async () => {
    const res = await db.execute(
      sql`select conname from pg_constraint where conrelid = 'document'::regclass and contype = 'c'`,
    );
    const names = res.rows.map((r) => r.conname as string);
    for (const kind of KINDS) expect(names).toContain(`document_${kind}_shape`);
    expect(names.length).toBe(KINDS.length + 20);
  });
});
