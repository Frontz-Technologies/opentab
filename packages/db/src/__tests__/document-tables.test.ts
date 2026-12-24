import { describe, it, expect } from "vitest";
import { getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  documents,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documentSeries,
  taxRates,
} from "../schema/index";

const targets = (table: Parameters<typeof getTableConfig>[0]) =>
  getTableConfig(table).foreignKeys.map((fk) => [
    fk.reference().columns[0].name,
    getTableName(fk.reference().foreignTable),
  ]);

describe("document tables foreign keys", () => {
  it("document", () => {
    expect(targets(documents)).toEqual([
      ["org_id", "organisation"],
      ["series_id", "document_series"],
      ["contact_id", "contact"],
      ["category_id", "expense_category"],
    ]);
  });

  it("lines, taxes, links and series", () => {
    expect(targets(documentLines)).toEqual([
      ["org_id", "organisation"],
      ["document_id", "document"],
      ["product_id", "product"],
    ]);
    expect(targets(documentLineTaxes)).toEqual([
      ["org_id", "organisation"],
      ["document_id", "document"],
      ["line_id", "document_line"],
      ["tax_rate_id", "tax_rate"],
    ]);
    expect(targets(documentLinks)).toEqual([
      ["org_id", "organisation"],
      ["from_document_id", "document"],
      ["to_document_id", "document"],
    ]);
    expect(targets(documentSeries)).toEqual([["org_id", "organisation"]]);
    expect(targets(taxRates)).toEqual([]);
  });
});
