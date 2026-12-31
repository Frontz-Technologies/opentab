import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let contactId: string;
let documentId: string;
let counter = 0;

type Row = Record<string, string | number | boolean | null>;

async function insert(table: string, row: Row): Promise<string> {
  const cols = Object.keys(row);
  const vals = cols.map((c) => sql`${row[c]}`);
  const res = await db.execute(
    sql`insert into ${sql.raw(table)} (${sql.raw(cols.join(", "))}) values (${sql.join(vals, sql`, `)}) returning id`,
  );
  return res.rows[0].id as string;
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

const next = () => (counter += 1);

const paymentRow = (over: Row = {}): Row => ({
  org_id: orgId,
  direction: "in",
  paid_on: "2026-01-02",
  amount: 10,
  currency_code: "EUR",
  exchange_rate: 1,
  origin: "manual",
  ...over,
});

const fileRow = (over: Row = {}): Row => {
  const n = next();
  return {
    org_id: orgId,
    storage_key: `k/${n}`,
    sha256: String(n).padStart(64, "0"),
    mime_type: "application/pdf",
    size: 10,
    original_name: "a.pdf",
    ...over,
  };
};

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  const org = await db.execute(
    sql`insert into organisation (name, slug, country_code, default_currency) values ('Org', 'org', 'CH', 'EUR') returning id`,
  );
  orgId = org.rows[0].id as string;
  contactId = (
    await db.execute(
      sql`insert into contact (org_id, display_name) values (${orgId}, 'C') returning id`,
    )
  ).rows[0].id as string;
  documentId = (
    await db.execute(
      sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, '2026-01-01', 'EUR', 1, '380', 'INV-1') returning id`,
    )
  ).rows[0].id as string;
});

afterAll(async () => {
  await teardown();
});

describe("AC-1 payment and allocation", () => {
  it("accepts a payment and an allocation", async () => {
    const payment = await insert("payment", paymentRow({ means_code: "58" }));
    await insert("payment_allocation", {
      org_id: orgId,
      payment_id: payment,
      document_id: documentId,
      amount: 10,
    });
  });

  it.each([
    ["payment_direction_valid", { direction: "sideways" }],
    ["payment_amount_positive", { amount: 0 }],
    ["payment_exchange_rate_positive", { exchange_rate: 0 }],
    ["payment_amount_positive", { amount: "NaN" }],
    ["payment_exchange_rate_positive", { exchange_rate: "NaN" }],
    ["payment_currency_valid", { currency_code: "eur" }],
    ["payment_currency_valid", { currency_code: "E1R" }],
    ["payment_reference_not_blank", { reference: "  " }],
  ] as [string, Row][])("rejects a payment: %s", async (name, over) => {
    await expectRejected("payment", paymentRow(over), name);
  });

  it("rejects a blank means code and accepts none", async () => {
    await expectRejected(
      "payment",
      paymentRow({ means_code: " " }),
      "payment_means_code_not_blank",
    );
    await insert("payment", paymentRow({ means_code: null }));
    await insert("payment", paymentRow({ means_code: "30" }));
  });

  it("accepts both directions", async () => {
    await insert("payment", paymentRow({ direction: "in" }));
    await insert("payment", paymentRow({ direction: "out" }));
  });

  it("rejects an allocation of NaN", async () => {
    const payment = await insert("payment", paymentRow());
    await expectRejected(
      "payment_allocation",
      {
        org_id: orgId,
        payment_id: payment,
        document_id: documentId,
        amount: "NaN",
      },
      "payment_allocation_amount_positive",
    );
  });

  it("rejects an allocation of zero", async () => {
    const payment = await insert("payment", paymentRow());
    await expectRejected(
      "payment_allocation",
      {
        org_id: orgId,
        payment_id: payment,
        document_id: documentId,
        amount: 0,
      },
      "payment_allocation_amount_positive",
    );
  });

  it("rejects a second allocation of one payment to one document", async () => {
    const payment = await insert("payment", paymentRow());
    const row = {
      org_id: orgId,
      payment_id: payment,
      document_id: documentId,
      amount: 5,
    };
    await insert("payment_allocation", row);
    await expectRejected(
      "payment_allocation",
      row,
      "payment_allocation_unique",
    );
  });

  it("refuses to delete a document that has an allocation", async () => {
    const doc = (
      await db.execute(
        sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, '2026-01-01', 'EUR', 1, '380', 'INV-2') returning id`,
      )
    ).rows[0].id as string;
    const payment = await insert("payment", paymentRow());
    await insert("payment_allocation", {
      org_id: orgId,
      payment_id: payment,
      document_id: doc,
      amount: 1,
    });
    await expect(
      db.execute(sql`delete from document where id = ${doc}`),
    ).rejects.toThrow();
  });

  it("deleting a payment removes its allocations", async () => {
    const payment = await insert("payment", paymentRow());
    await insert("payment_allocation", {
      org_id: orgId,
      payment_id: payment,
      document_id: documentId,
      amount: 1,
    });
    await db.execute(sql`delete from payment where id = ${payment}`);
    const res = await db.execute(
      sql`select 1 from payment_allocation where payment_id = ${payment}`,
    );
    expect(res.rows).toHaveLength(0);
  });

  it("deleting a contact keeps its payment and the organisation", async () => {
    const contact = (
      await db.execute(
        sql`insert into contact (org_id, display_name) values (${orgId}, 'D') returning id`,
      )
    ).rows[0].id as string;
    const payment = await insert(
      "payment",
      paymentRow({ contact_id: contact }),
    );
    await db.execute(sql`delete from contact where id = ${contact}`);
    const res = await db.execute(
      sql`select org_id, contact_id from payment where id = ${payment}`,
    );
    expect(res.rows[0].org_id).toBe(orgId);
    expect(res.rows[0].contact_id).toBeNull();
  });
});

describe("AC-2 fiscal period", () => {
  it("accepts a one-day period and rejects an end before the start", async () => {
    await insert("fiscal_period", {
      org_id: orgId,
      starts_on: "2026-01-01",
      ends_on: "2026-01-01",
      closed_at: "2030-01-01T00:00:00Z",
    });
    await expectRejected(
      "fiscal_period",
      {
        org_id: orgId,
        starts_on: "2026-02-01",
        ends_on: "2026-01-31",
        closed_at: "2030-01-01T00:00:00Z",
      },
      "fiscal_period_range_valid",
    );
  });

  it("deleting the user who closed a period keeps the period and clears the user", async () => {
    await db.execute(
      sql`insert into "user" (id, email, name) values ('u-closer', 'closer@example.test', 'Closer')`,
    );
    const period = await insert("fiscal_period", {
      org_id: orgId,
      starts_on: "2028-01-01",
      ends_on: "2028-03-31",
      closed_at: "2030-01-01T00:00:00Z",
      closed_by_user_id: "u-closer",
    });
    await db.execute(sql`delete from "user" where id = 'u-closer'`);
    const res = await db.execute(
      sql`select org_id, closed_by_user_id from fiscal_period where id = ${period}`,
    );
    expect(res.rows[0].org_id).toBe(orgId);
    expect(res.rows[0].closed_by_user_id).toBeNull();
  });

  it("rejects two closed periods with the same start, not reopened ones", async () => {
    const closed = {
      org_id: orgId,
      starts_on: "2027-01-01",
      ends_on: "2027-03-31",
      closed_at: "2027-04-01T00:00:00Z",
    };
    const reopened = { ...closed, reopened_at: "2027-04-02T00:00:00Z" };
    await insert("fiscal_period", reopened);
    await insert("fiscal_period", reopened);
    await insert("fiscal_period", closed);
    await expectRejected(
      "fiscal_period",
      closed,
      "fiscal_period_org_starts_on",
    );
  });
});

describe("AC-3 file and attachment", () => {
  it("accepts a file and an attachment of each provenance", async () => {
    for (const provenance of ["manual", "original", "fetched"]) {
      const file = await insert("file", fileRow());
      await insert("document_attachment", {
        org_id: orgId,
        document_id: documentId,
        file_id: file,
        provenance,
      });
    }
  });

  it.each([
    ["file_sha256_valid", { sha256: "A".repeat(64) }],
    ["file_sha256_valid", { sha256: "a".repeat(63) }],
    ["file_text_not_blank", { storage_key: " " }],
    ["file_text_not_blank", { mime_type: "" }],
    ["file_text_not_blank", { original_name: "  " }],
    ["file_size_nonneg", { size: -1 }],
    ["file_ai_confidence_range", { ai_confidence: 1.5 }],
    ["file_ai_confidence_range", { ai_confidence: "NaN" }],
  ] as [string, Row][])("rejects a file: %s", async (name, over) => {
    await expectRejected("file", fileRow(over), name);
  });

  it("rejects an unknown provenance", async () => {
    const file = await insert("file", fileRow());
    await expectRejected(
      "document_attachment",
      {
        org_id: orgId,
        document_id: documentId,
        file_id: file,
        provenance: "scan",
      },
      "document_attachment_provenance_valid",
    );
  });

  it("rejects a repeated storage key and a repeated hash in one organisation", async () => {
    const row = fileRow();
    await insert("file", row);
    await expectRejected(
      "file",
      { ...row, sha256: "f".repeat(64) },
      "file_storage_key",
    );
    await expectRejected(
      "file",
      { ...row, storage_key: "other" },
      "file_org_sha256",
    );
  });

  it("rejects attaching one file twice to a document", async () => {
    const file = await insert("file", fileRow());
    const row = {
      org_id: orgId,
      document_id: documentId,
      file_id: file,
      provenance: "manual",
    };
    await insert("document_attachment", row);
    await expectRejected(
      "document_attachment",
      row,
      "document_attachment_unique",
    );
  });

  it("refuses to delete an attached file, and deleting the document drops the attachment", async () => {
    const doc = (
      await db.execute(
        sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, '2026-01-01', 'EUR', 1, '380', 'INV-3') returning id`,
      )
    ).rows[0].id as string;
    const file = await insert("file", fileRow());
    await insert("document_attachment", {
      org_id: orgId,
      document_id: doc,
      file_id: file,
      provenance: "manual",
    });
    await expect(
      db.execute(sql`delete from file where id = ${file}`),
    ).rejects.toThrow();
    await db.execute(sql`delete from document where id = ${doc}`);
    await db.execute(sql`delete from file where id = ${file}`);
  });
});

describe("AC-4 contact identifier", () => {
  it.each(["vat", "tin", "icd:0088", "gr:gemi"])(
    "accepts scheme %s",
    async (scheme) => {
      const contact = (
        await db.execute(
          sql`insert into contact (org_id, display_name) values (${orgId}, 'I') returning id`,
        )
      ).rows[0].id as string;
      await insert("contact_identifier", {
        org_id: orgId,
        contact_id: contact,
        scheme,
        value: "123",
      });
    },
  );

  it("rejects a blank value and a lower-case country", async () => {
    const base = { org_id: orgId, contact_id: contactId, scheme: "tin" };
    await expectRejected(
      "contact_identifier",
      { ...base, value: "  " },
      "contact_identifier_value_not_blank",
    );
    await expectRejected(
      "contact_identifier",
      { ...base, value: "1", country_code: "gr" },
      "contact_identifier_country_valid",
    );
  });

  it.each(["VAT", "icd:88", "gr", "gr:x", "vat ", "x:gemi:y"])(
    "rejects scheme %s",
    async (scheme) => {
      await expectRejected(
        "contact_identifier",
        { org_id: orgId, contact_id: contactId, scheme, value: "1" },
        "contact_identifier_scheme_valid",
      );
    },
  );

  it("rejects a second value of one scheme, and deleting the contact drops the identifiers", async () => {
    const contact = (
      await db.execute(
        sql`insert into contact (org_id, display_name) values (${orgId}, 'J') returning id`,
      )
    ).rows[0].id as string;
    const row = {
      org_id: orgId,
      contact_id: contact,
      scheme: "vat",
      value: "1",
    };
    await insert("contact_identifier", row);
    await expectRejected(
      "contact_identifier",
      { ...row, value: "2" },
      "contact_identifier_unique",
    );
    await db.execute(sql`delete from contact where id = ${contact}`);
    const res = await db.execute(
      sql`select 1 from contact_identifier where contact_id = ${contact}`,
    );
    expect(res.rows).toHaveLength(0);
  });
});

describe("AC-5 bridge columns", () => {
  const bridge = async () => {
    const doc = (
      await db.execute(
        sql`insert into document (amounts_mode, org_id, kind, direction, origin, issuer, status, contact_id, issue_date, currency_code, exchange_rate, type_code, number) values ('computed', ${orgId}, 'invoice', 'sale', 'manual', 'opentab', 'issued', ${contactId}, '2026-01-01', 'EUR', 1, '380', ${`B-${next()}`}) returning id`,
      )
    ).rows[0].id as string;
    const inbound = await insert("inbound_document", {
      org_id: orgId,
      country_code: "GR",
      kind: "invoice",
      direction: "sale",
      document_id: doc,
    });
    const flag = await insert("document_flag", {
      org_id: orgId,
      kind: "test",
      document_id: doc,
      related_document_id: doc,
    });
    const submission = await insert("country_integration_submission", {
      org_id: orgId,
      country_code: "GR",
      kind: "mydata",
      document_id: doc,
    });
    return { doc, inbound, flag, submission };
  };
  const count = async (table: string, id: string) =>
    (await db.execute(sql`select 1 from ${sql.raw(table)} where id = ${id}`))
      .rows.length;

  it("deleting the document nulls the inbound link and removes flags and submissions", async () => {
    const b = await bridge();
    await db.execute(sql`delete from document where id = ${b.doc}`);
    const inbound = await db.execute(
      sql`select org_id, document_id from inbound_document where id = ${b.inbound}`,
    );
    expect(inbound.rows[0].org_id).toBe(orgId);
    expect(inbound.rows[0].document_id).toBeNull();
    expect(await count("document_flag", b.flag)).toBe(0);
    expect(await count("country_integration_submission", b.submission)).toBe(0);
  });

  it("deleting the related document removes the flag that points at it", async () => {
    const own = await bridge();
    const other = await bridge();
    const flag = await insert("document_flag", {
      org_id: orgId,
      kind: "test",
      document_id: own.doc,
      related_document_id: other.doc,
    });
    await db.execute(sql`delete from document where id = ${other.doc}`);
    expect(await count("document_flag", flag)).toBe(0);
    await db.execute(sql`delete from document where id = ${own.doc}`);
  });
});
