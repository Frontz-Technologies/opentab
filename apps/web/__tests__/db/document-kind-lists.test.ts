// The lists in lib/books and the CHECKs of the document tables are the same, both ways.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  DIRECTION,
  KIND_STATUSES,
  KINDS,
  LINK_PAIRS,
  TYPE_CODE,
  UNIT_CODES,
} from "@/lib/books";
import { LINE_CATEGORIES } from "@/lib/books/client";

let db: TestDatabase;
let teardown: () => Promise<void>;

// UNCL5305 categories of a VAT line (Peppol BIS 3):
// https://docs.peppol.eu/poacc/billing/3.0/codelist/UNCL5305/
const VAT_CATEGORIES = ["S", "Z", "E", "AE", "K", "G", "O", "L", "M"];

async function checkDefinition(table: string, name: string): Promise<string> {
  const res = await db.execute(
    sql`select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = ${table}::regclass and conname = ${name}`,
  );
  expect(res.rows, `${table}.${name}`).toHaveLength(1);
  return res.rows[0].def as string;
}

const literals = (text: string) =>
  [...text.matchAll(/'([^']*)'/g)].map((m) => m[1]);

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});

afterAll(async () => {
  await teardown();
});

describe("document lists in code and in the CHECKs", () => {
  it("kinds", async () => {
    const def = await checkDefinition("document", "document_kind_valid");
    expect(literals(def).sort()).toEqual([...KINDS].sort());
  });

  it("purchase kinds", async () => {
    const def = await checkDefinition(
      "document",
      "document_direction_matches_kind",
    );
    const purchase = KINDS.filter((k) => DIRECTION[k] === "purchase");
    expect(
      literals(def)
        .filter((l) => l !== "purchase" && l !== "sale")
        .sort(),
    ).toEqual([...purchase].sort());
  });

  it("statuses per kind", async () => {
    const def = await checkDefinition("document", "document_status_valid");
    const perKind = def
      .split("WHEN ")
      .slice(1)
      .map((part) => {
        const [kind, ...statuses] = literals(part.split("ELSE")[0]);
        return [kind, statuses.sort()] as const;
      });
    const expected = KINDS.map(
      (k) => [k, [...KIND_STATUSES[k]].sort()] as const,
    );
    expect(perKind.sort()).toEqual(expected.sort());
  });

  it("type code per kind", async () => {
    for (const kind of KINDS) {
      const def = await checkDefinition("document", `document_${kind}_shape`);
      const code = TYPE_CODE[kind];
      expect(def).toContain(
        code === null ? "type_code IS NULL" : `type_code)::text = '${code}'`,
      );
    }
  });

  it("unit codes", async () => {
    const def = await checkDefinition(
      "document_line",
      "document_line_unit_code_valid",
    );
    expect(literals(def).sort()).toEqual([...UNIT_CODES].sort());
  });

  it("product unit codes and VAT categories", async () => {
    const units = await checkDefinition("product", "product_unit_code_valid");
    expect(literals(units).sort()).toEqual([...UNIT_CODES].sort());
    const categories = await checkDefinition(
      "product",
      "product_category_code_valid",
    );
    expect(literals(categories).sort()).toEqual([...LINE_CATEGORIES].sort());
  });

  it("link types", async () => {
    const def = await checkDefinition(
      "document_link",
      "document_link_type_valid",
    );
    expect(literals(def).sort()).toEqual(Object.keys(LINK_PAIRS).sort());
  });

  it("vat categories", async () => {
    const def = await checkDefinition(
      "document_line_tax",
      "document_line_tax_vat_category",
    );
    expect(
      literals(def)
        .filter((l) => l !== "vat")
        .sort(),
    ).toEqual([...VAT_CATEGORIES].sort());
  });

  it("series kinds are the sale kinds", async () => {
    const def = await checkDefinition(
      "document_series",
      "document_series_kind_valid",
    );
    const sale = KINDS.filter((k) => DIRECTION[k] === "sale");
    expect(literals(def).sort()).toEqual([...sale].sort());
  });
});
