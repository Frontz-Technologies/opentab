import { describe, expect, it } from "vitest";
import { parseRequestedDoc } from "../lib/country/providers/gr/integrations/mydata/inbound/parser";
import { fixture } from "./fixtures/mydata/builders";

const base = fixture("single-invoice-no-list.xml").toString("utf8");

function withEdit(from: string, to: string): Buffer {
  expect(base).toContain(from);
  return Buffer.from(base.replace(from, to));
}

describe("number forms the official schema allows", () => {
  it.each([
    ["12.500", "12.50"],
    ["0.000", "0.00"],
    ["+5", "5"],
    ["007.50", "007.50"],
    ["007.500", "7.50"],
    [".5", "0.5"],
    ["5.", "5"],
    ["-0.00", "0.00"],
    [" 2.40 ", "2.40"],
  ])("reads a line VAT written %j as %j", (written, stored) => {
    const page = parseRequestedDoc(
      withEdit(
        "<vatAmount>2.40</vatAmount>",
        `<vatAmount>${written}</vatAmount>`,
      ),
    );
    expect(page.rejected).toEqual([]);
    expect(page.invoices[0]!.invoiceDetails[0]!.vatAmount).toBe(stored);
  });

  it("reads a summary total written with extra zeros, without rounding", () => {
    const page = parseRequestedDoc(
      withEdit(
        "<totalGrossValue>12.40</totalGrossValue>",
        "<totalGrossValue>12.400</totalGrossValue>",
      ),
    );
    expect(page.invoices[0]!.invoiceSummary.totalGrossValue).toBe("12.40");
  });

  it("keeps a record whose unread fields hold odd forms", () => {
    const xml = base
      .replace("<branch>0</branch>", "<branch>-1</branch>")
      .replace(
        "</invoiceDetails>",
        "<incomeClassification><amount>1.234</amount></incomeClassification></invoiceDetails>",
      )
      .replace(
        "</invoiceSummary>",
        "</invoiceSummary><paymentMethods><paymentMethodDetails><type>3</type><amount>1.234</amount><tipAmount>-1</tipAmount></paymentMethodDetails></paymentMethods>",
      );
    const page = parseRequestedDoc(Buffer.from(xml));
    expect(page.rejected).toEqual([]);
    expect(page.invoices).toHaveLength(1);
  });
});

describe("values the schema forbids are still skipped", () => {
  it.each([
    ["1.234", "decimals"],
    ["-1.00", "negative"],
    ["1234567890123456", "too_long"],
    ["12,5", "not_number"],
    ["", "empty"],
    ["   ", "empty"],
  ])("sets aside a line VAT of %j with reason %s", (written, reason) => {
    const page = parseRequestedDoc(
      withEdit(
        "<vatAmount>2.40</vatAmount>",
        `<vatAmount>${written}</vatAmount>`,
      ),
    );
    expect(page.invoices).toEqual([]);
    expect(page.rejected).toEqual([
      {
        list: "invoices",
        index: 0,
        mark: "999000000030",
        paths: ["invoiceDetails[0].vatAmount"],
        reasons: [reason],
        issueDate: "2025-06-01",
      },
    ]);
  });

  it("names a missing amount and never carries the value", () => {
    const page = parseRequestedDoc(withEdit("<vatAmount>2.40</vatAmount>", ""));
    expect(page.rejected[0]!.reasons).toEqual(["missing"]);
    const secret = parseRequestedDoc(
      withEdit("<vatAmount>2.40</vatAmount>", "<vatAmount>9.9999</vatAmount>"),
    );
    expect(secret.rejected[0]!.reasons).toEqual(["decimals"]);
    expect(JSON.stringify(secret.rejected)).not.toContain("9.9999");
  });

  it("keeps the rest of the page when one record is refused", () => {
    const two = base.replace(
      "</invoicesDoc>",
      base
        .slice(base.indexOf("<invoice>"), base.indexOf("</invoicesDoc>"))
        .replace("999000000030", "999000000031")
        .replace(
          "<vatAmount>2.40</vatAmount>",
          "<vatAmount>-1.00</vatAmount>",
        ) + "</invoicesDoc>",
    );
    const page = parseRequestedDoc(Buffer.from(two));
    expect(page.invoices.map((i) => i.mark)).toEqual(["999000000030"]);
    expect(page.rejected.map((r) => r.mark)).toEqual(["999000000031"]);
  });
});
