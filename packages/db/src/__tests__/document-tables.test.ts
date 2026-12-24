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
    fk
      .reference()
      .columns.map((c) => c.name)
      .join("+"),
    getTableName(fk.reference().foreignTable),
  ]);

describe("document tables foreign keys", () => {
  it("document", () => {
    expect(targets(documents)).toEqual([
      ["org_id", "organisation"],
      ["org_id+series_id", "document_series"],
      ["org_id+contact_id", "contact"],
      ["org_id+category_id", "expense_category"],
    ]);
  });

  it("lines, taxes, links and series", () => {
    expect(targets(documentLines)).toEqual([
      ["org_id", "organisation"],
      ["org_id+document_id", "document"],
      ["org_id+product_id", "product"],
    ]);
    expect(targets(documentLineTaxes)).toEqual([
      ["org_id", "organisation"],
      ["org_id+document_id", "document"],
      ["org_id+line_id", "document_line"],
      ["tax_rate_id", "tax_rate"],
    ]);
    expect(targets(documentLinks)).toEqual([
      ["org_id", "organisation"],
      ["org_id+from_document_id", "document"],
      ["org_id+to_document_id", "document"],
    ]);
    expect(targets(documentSeries)).toEqual([["org_id", "organisation"]]);
    expect(targets(taxRates)).toEqual([]);
  });
});
