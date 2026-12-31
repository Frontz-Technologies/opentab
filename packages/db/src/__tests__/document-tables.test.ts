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
  payments,
  paymentAllocations,
  fiscalPeriods,
  files,
  documentAttachments,
  contactIdentifiers,
  inboundDocuments,
  documentFlags,
  countryIntegrationSubmissions,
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
      ["org_id+series_id+kind", "document_series"],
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
      ["tax_rate_id", "tax_rate"],
      ["org_id+document_id+line_id", "document_line"],
    ]);
    expect(targets(documentLinks)).toEqual([
      ["org_id", "organisation"],
      ["org_id+from_document_id", "document"],
      ["org_id+to_document_id", "document"],
    ]);
    expect(targets(documentSeries)).toEqual([["org_id", "organisation"]]);
    expect(targets(taxRates)).toEqual([]);
  });

  it("payments, files, identifiers and bridge columns", () => {
    expect(targets(payments)).toEqual([
      ["org_id", "organisation"],
      ["org_id+contact_id", "contact"],
      ["org_id+auto_document_id", "document"],
    ]);
    expect(targets(paymentAllocations)).toEqual([
      ["org_id", "organisation"],
      ["org_id+payment_id", "payment"],
      ["org_id+document_id", "document"],
    ]);
    expect(targets(fiscalPeriods)).toEqual([
      ["org_id", "organisation"],
      ["closed_by_user_id", "user"],
      ["reopened_by_user_id", "user"],
    ]);
    expect(targets(files)).toEqual([["org_id", "organisation"]]);
    expect(targets(documentAttachments)).toEqual([
      ["org_id", "organisation"],
      ["org_id+document_id", "document"],
      ["org_id+file_id", "file"],
    ]);
    expect(targets(contactIdentifiers)).toEqual([
      ["org_id", "organisation"],
      ["org_id+contact_id", "contact"],
    ]);
    for (const table of [
      inboundDocuments,
      documentFlags,
      countryIntegrationSubmissions,
    ]) {
      expect(targets(table)).toContainEqual(["org_id+document_id", "document"]);
    }
  });
});

describe("document line indexes", () => {
  it("has one on organisation and product, for the product delete and the product's lines", () => {
    const index = getTableConfig(documentLines).indexes.find(
      (i) => i.config.name === "document_line_org_product_idx",
    );
    expect(
      index?.config.columns.map((c) => (c as { name: string }).name),
    ).toEqual(["org_id", "product_id"]);
  });
});
