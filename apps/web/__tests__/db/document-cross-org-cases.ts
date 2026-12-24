import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

export interface CrossOrgDb {
  /** Runs one statement in its own transaction, as the table owner or as opentab_app in `orgId`. */
  run(as: "owner" | "app", orgId: string, text: string): Promise<void>;
  /** Reads rows as the table owner. */
  query(text: string): Promise<Record<string, unknown>[]>;
}

export const orgs = { A: randomUUID(), B: randomUUID() };
const ids = (org: string) => ({
  contact: randomUUID(),
  product: randomUUID(),
  category: randomUUID(),
  series: randomUUID(),
  document: randomUUID(),
  line: randomUUID(),
  org,
});
const a = ids(orgs.A);
const b = ids(orgs.B);
/** A second document of organisation A, for a link inside it. */
const secondDocument = randomUUID();

const documentSql = (
  org: string,
  over: {
    id?: string;
    contact?: string | null;
    series?: string;
    category?: string;
    kind?: "invoice" | "bill";
  } = {},
) => {
  const kind = over.kind ?? "invoice";
  const sale = kind === "invoice";
  const col = (v: string | null | undefined) => (v ? `'${v}'` : "null");
  return `insert into document (id, org_id, kind, direction, origin, issuer, status, type_code, number, contact_id, series_id, category_id, issue_date, currency_code, exchange_rate)
    values (${col(over.id ?? randomUUID())}, '${org}', '${kind}', '${sale ? "sale" : "purchase"}', 'manual', '${sale ? "opentab" : "external"}', '${sale ? "issued" : "booked"}', '380', 'N-${randomUUID().slice(0, 8)}', ${col(over.contact)}, ${col(over.series)}, ${col(over.category)}, '2026-01-01', 'EUR', 1)`;
};
let position = 100;
const lineSql = (
  org: string,
  document: string,
  product: string | null = null,
) =>
  `insert into document_line (org_id, document_id, position, product_id, name, quantity, unit_price, net_amount)
   values ('${org}', '${document}', ${(position += 1)}, ${product ? `'${product}'` : "null"}, 'x', 1, 10, 10)`;
const taxSql = (org: string, document: string, line: string, type = "fee") =>
  `insert into document_line_tax (org_id, document_id, line_id, tax_type, category_code, rate, base_amount, amount)
   values ('${org}', '${document}', '${line}', '${type}', ${type === "vat" ? "'S'" : "null"}, 24, 10, 2.4)`;
const linkSql = (org: string, from: string, to: string, type = "credits") =>
  `insert into document_link (org_id, from_document_id, to_document_id, type) values ('${org}', '${from}', '${to}', '${type}')`;

const REFERENCES: [string, string, () => string][] = [
  [
    "document_line_document_fk",
    "line to a document",
    () => lineSql(orgs.A, b.document),
  ],
  [
    "document_line_product_fk",
    "line to a product",
    () => lineSql(orgs.A, a.document, b.product),
  ],
  [
    "document_line_tax_line_fk",
    "line tax to a line",
    () => taxSql(orgs.A, a.document, b.line),
  ],
  [
    "document_line_tax_line_fk",
    "line tax to a document",
    () => taxSql(orgs.A, b.document, a.line),
  ],
  [
    "document_link_from_fk",
    "link from a document",
    () => linkSql(orgs.A, b.document, a.document),
  ],
  [
    "document_link_to_fk",
    "link to a document",
    () => linkSql(orgs.A, a.document, b.document),
  ],
  [
    "document_series_fk",
    "document to a series",
    () => documentSql(orgs.A, { contact: a.contact, series: b.series }),
  ],
  [
    "document_contact_fk",
    "document to a contact",
    () => documentSql(orgs.A, { contact: b.contact }),
  ],
  [
    "document_category_fk",
    "bill to a category",
    () => documentSql(orgs.A, { kind: "bill", category: b.category }),
  ],
];

const SAME_ORG: [string, (as: string) => string][] = [
  ["line", () => lineSql(orgs.A, a.document, a.product)],
  ["line tax", (as) => taxSql(orgs.A, a.document, a.line, "fee")],
  [
    "link",
    (as) =>
      linkSql(
        orgs.A,
        a.document,
        secondDocument,
        as === "owner" ? "credits" : "debits",
      ),
  ],
  [
    "document",
    () => documentSql(orgs.A, { contact: a.contact, series: a.series }),
  ],
  ["bill", () => documentSql(orgs.A, { kind: "bill", category: a.category })],
];

async function seed(
  db: CrossOrgDb,
  org: string,
  x: ReturnType<typeof ids>,
  label: string,
) {
  await db.run(
    "owner",
    org,
    `insert into organisation (id, name, slug) values ('${org}', '${label}', 'x-${org}')`,
  );
  await db.run(
    "owner",
    org,
    `insert into contact (id, org_id, display_name) values ('${x.contact}', '${org}', 'c')`,
  );
  await db.run(
    "owner",
    org,
    `insert into product (id, org_id, name) values ('${x.product}', '${org}', 'p')`,
  );
  await db.run(
    "owner",
    org,
    `insert into expense_category (id, org_id, group_code, code, name) values ('${x.category}', '${org}', 'rent', 'rent-${org}', 'r')`,
  );
  await db.run(
    "owner",
    org,
    `insert into document_series (id, org_id, kind, prefix) values ('${x.series}', '${org}', 'invoice', 'I-')`,
  );
  await db.run(
    "owner",
    org,
    documentSql(org, { id: x.document, contact: x.contact }),
  );
  await db.run(
    "owner",
    org,
    `insert into document_line (id, org_id, document_id, position, product_id, name, quantity, unit_price, net_amount) values ('${x.line}', '${org}', '${x.document}', 1, '${x.product}', 'x', 1, 10, 10)`,
  );
}

/** A child of one organisation that points at a parent of another is refused by the database. */
export function crossOrgCases(db: CrossOrgDb): void {
  beforeAll(async () => {
    await seed(db, orgs.A, a, "A");
    await seed(db, orgs.B, b, "B");
    await db.run(
      "owner",
      orgs.A,
      documentSql(orgs.A, {
        id: secondDocument,
        contact: a.contact,
      }),
    );
  }, 120_000);

  describe.each(["owner", "app"] as const)("as %s", (as) => {
    it.each(REFERENCES)("refuses %s (%s)", async (constraint, _name, text) => {
      await expect(db.run(as, orgs.A, text())).rejects.toThrow(
        new RegExp(constraint),
      );
    });

    it.each(SAME_ORG)(
      "accepts a %s inside one organisation",
      async (_name, text) => {
        await db.run(as, orgs.A, text(as));
      },
    );
  });

  it("deleting a product keeps the line and its document", async () => {
    await db.run(
      "app",
      orgs.A,
      `delete from product where id = '${a.product}'`,
    );
    const rows = await db.query(
      `select l.org_id, l.product_id, d.id as document_id from document_line l join document d on d.id = l.document_id where l.id = '${a.line}'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].org_id).toBe(orgs.A);
    expect(rows[0].product_id).toBeNull();
  });

  it("deleting a contact, series or category in use is refused", async () => {
    await expect(
      db.run("app", orgs.A, `delete from contact where id = '${a.contact}'`),
    ).rejects.toThrow(/document_contact_fk/);
    await expect(
      db.run(
        "app",
        orgs.A,
        `delete from document_series where id = '${a.series}'`,
      ),
    ).rejects.toThrow(/document_series_fk/);
    await expect(
      db.run(
        "app",
        orgs.A,
        `delete from expense_category where id = '${a.category}'`,
      ),
    ).rejects.toThrow(/document_category_fk/);
    const rows = await db.query(
      `select id from document where id = '${a.document}'`,
    );
    expect(rows).toHaveLength(1);
  });
}
