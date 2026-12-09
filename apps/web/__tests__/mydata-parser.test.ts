import { describe, it, expect } from "vitest";
import { parseRequestedDoc } from "../lib/country/providers/gr/integrations/mydata/inbound/parser";
import { MydataInboundError } from "../lib/country/providers/gr/integrations/mydata/inbound/errors";
import { XML_LIMITS } from "../lib/country/providers/gr/integrations/mydata/inbound/xml-tree";
import {
  deepXml,
  entityBombXml,
  fixture,
  oversizedBuffer,
  wideXml,
} from "./fixtures/mydata/builders";

const NS = "http://www.aade.gr/myDATA/invoice/v1.0";

function parseError(body: Buffer): MydataInboundError {
  try {
    parseRequestedDoc(body);
  } catch (err) {
    expect(err).toBeInstanceOf(MydataInboundError);
    return err as MydataInboundError;
  }
  throw new Error("expected a MydataInboundError");
}

function expectCode(name: string, code: string) {
  expect(parseError(fixture(name)).code).toBe(code);
}

function leakSurface(err: MydataInboundError): string {
  return [
    err.message,
    String(err),
    JSON.stringify(err),
    err.stack ?? "",
    JSON.stringify(err.paths ?? []),
  ].join("\n");
}

describe("parseRequestedDoc: fixtures", () => {
  it("parses page 1 with a continuation token and exact amount strings", () => {
    const page = parseRequestedDoc(fixture("received-page-1.xml"));
    expect(page.continuation).toEqual({
      nextPartitionKey: "PK+/=&% 1",
      nextRowKey: "RK+/=&% 2",
    });
    expect(page.rejected).toEqual([]);
    const [inv] = page.invoices;
    expect(inv.mark).toBe("999000000001");
    expect(inv.invoiceHeader.invoiceType).toBe("2.1");
    expect(inv.invoiceDetails).toHaveLength(3);
    expect(inv.invoiceDetails.map((l) => l.vatCategory)).toEqual([
      "1",
      "2",
      "7",
    ]);
    expect(inv.invoiceDetails[2].vatExemptionCategory).toBe("1");
    expect(inv.invoiceDetails[0].quantity).toBe("2");
    expect(inv.invoiceDetails[1].quantity).toBe("1.5");
    expect(inv.invoiceSummary.totalNetValue).toBe("170.00");
    expect(inv.invoiceSummary.totalVatAmount).toBe("30.50");
    expect(inv.invoiceSummary.totalWithheldAmount).toBe("0.00");
    expect(inv.invoiceSummary.totalGrossValue).toBe("200.50");
    expect(inv.downloadingInvoiceUrl).toBe(
      "https://example.test/invoice/999000000001",
    );
    expect(inv.issuer?.name).toBe("Δοκιμαστική Προμηθευτής ΑΕ");
    expect(inv.invoiceDetails[1].expensesClassification[0].amount).toBe(
      "50.00",
    );
    expect(inv.paymentMethods?.[0].amount).toBe("200.50");
  });

  it("parses page 2: credit note, cancelled invoice and cancellation entry", () => {
    const page = parseRequestedDoc(fixture("received-page-2.xml"));
    expect(page.continuation).toBeNull();
    expect(page.invoices).toHaveLength(2);
    const [credit, cancelled] = page.invoices;
    expect(credit.invoiceHeader.invoiceType).toBe("5.1");
    expect(credit.invoiceHeader.correlatedInvoices).toEqual(["999000000001"]);
    expect(cancelled.cancelledByMark).toBe("999000000004");
    expect(page.cancelledInvoices).toEqual([
      {
        invoiceMark: "999000000003",
        cancellationMark: "999000000004",
        cancellationDate: "2025-03-22",
      },
    ]);
  });

  it("parses transmitted-mixed: foreign counterpart, receipt, withholding, prefixed variant", () => {
    const page = parseRequestedDoc(fixture("transmitted-mixed.xml"));
    expect(page.rejected).toEqual([]);
    expect(page.invoices).toHaveLength(4);
    const [foreign, receipt, withheld, prefixed] = page.invoices;
    expect(foreign.counterpart).toMatchObject({
      vatNumber: "DE000000001",
      country: "DE",
      name: "Beispiel GmbH",
      address: { postalCode: "10115", city: "Berlin" },
    });
    expect(foreign.invoiceDetails[0].incomeClassification[0].amount).toBe(
      "300.00",
    );
    expect(receipt.counterpart).toBeUndefined();
    expect(receipt.invoiceHeader.invoiceType).toBe("11.1");
    expect(withheld.invoiceDetails[0].withheldAmount).toBe("200.00");
    expect(withheld.invoiceSummary).toMatchObject({
      totalNetValue: "1000.00",
      totalVatAmount: "240.00",
      totalWithheldAmount: "200.00",
      totalGrossValue: "1040.00",
    });
    // Above 2^53: must stay exact.
    expect(prefixed.mark).toBe("9990000000000001");
    expect(prefixed.invoiceSummary.totalGrossValue).toBe("124.62");
  });

  it("parses the four non-invoice lists", () => {
    const page = parseRequestedDoc(fixture("events-only.xml"));
    expect(page.rejected).toEqual([]);
    expect(page.invoices).toEqual([]);
    expect(page.cancelledInvoices).toHaveLength(1);
    expect(page.incomeClassifications[0]).toMatchObject({
      invoiceMark: "999000000022",
      classificationMark: "999000000023",
    });
    expect(
      page.incomeClassifications[0].invoicesIncomeClassificationDetails[0]
        .incomeClassificationDetailData[0].amount,
    ).toBe("100.00");
    expect(
      page.expensesClassifications[0].invoicesExpensesClassificationDetails[0]
        .expensesClassificationDetailData[0].vatAmount,
    ).toBe("12.00");
    expect(page.paymentMethods[0].paymentMethodDetails[0].amount).toBe("62.00");
  });

  it("parses an empty page and a one-invoice page without a list", () => {
    const empty = parseRequestedDoc(fixture("empty-requested-doc.xml"));
    expect(empty.invoices).toEqual([]);
    expect(empty.continuation).toBeNull();
    const single = parseRequestedDoc(fixture("single-invoice-no-list.xml"));
    expect(single.invoices).toHaveLength(1);
    expect(single.invoices[0].invoiceDetails).toHaveLength(1);
  });

  it("turns a ResponseDoc into aade_error with codes only", () => {
    const err = parseError(fixture("response-error-104.xml"));
    expect(err.code).toBe("aade_error");
    expect(err.aadeCodes).toEqual([104]);
    expect(leakSurface(err)).not.toContain("Fictional operational error text");
  });

  it("keeps every amount field a string", () => {
    for (const name of [
      "received-page-1.xml",
      "received-page-2.xml",
      "transmitted-mixed.xml",
    ]) {
      for (const inv of parseRequestedDoc(fixture(name)).invoices) {
        for (const value of Object.values(inv.invoiceSummary)) {
          if (!Array.isArray(value)) expect(typeof value).toBe("string");
        }
        expect(typeof inv.mark).toBe("string");
      }
    }
  });
});

describe("parseRequestedDoc: BOM, CDATA, prefixes", () => {
  it("accepts a UTF-8 BOM and CDATA text", () => {
    const xml = fixture("single-invoice-no-list.xml")
      .toString("utf8")
      .replace("<series>S</series>", "<series><![CDATA[S&1]]></series>");
    const body = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(xml, "utf8"),
    ]);
    const page = parseRequestedDoc(body);
    expect(page.invoices[0].invoiceHeader.series).toBe("S&1");
  });

  it("gives the same result for a default and a prefixed namespace", () => {
    const plain = fixture("single-invoice-no-list.xml").toString("utf8");
    const prefixed = plain
      .replace(
        '<RequestedDoc xmlns="' + NS + '">',
        '<p:RequestedDoc xmlns:p="' + NS + '">',
      )
      .replace("</RequestedDoc>", "</p:RequestedDoc>")
      .replace(/<(\/?)([A-Za-z]+)(?=[ >/])/g, (m, slash, name) =>
        name === "RequestedDoc" ? m : `<${slash}p:${name}`,
      );
    expect(prefixed).toContain("<p:invoice>");
    expect(parseRequestedDoc(Buffer.from(prefixed))).toEqual(
      parseRequestedDoc(Buffer.from(plain)),
    );
  });
});

describe("parseRequestedDoc: page-level rejections", () => {
  it.each([
    ["bad-doctype.xml", "unsafe_xml"],
    ["bad-undefined-entity.xml", "unsafe_xml"],
    ["bad-wrong-namespace.xml", "invalid_document"],
    ["bad-unclosed.xml", "not_xml"],
    ["bad-half-token.xml", "invalid_document"],
  ])("%s fails the page as %s", (name, code) => {
    expectCode(name, code);
  });

  it("rejects an entity-expansion bomb", () => {
    expect(parseError(Buffer.from(entityBombXml())).code).toBe("unsafe_xml");
  });

  it("rejects a wrong root element and a wrong namespace on a child", () => {
    const other = `<Other xmlns="${NS}"/>`;
    expect(parseError(Buffer.from(other)).code).toBe("invalid_document");
    const child = `<RequestedDoc xmlns="${NS}"><invoicesDoc xmlns="http://example.test/x"><invoice/></invoicesDoc></RequestedDoc>`;
    expect(parseError(Buffer.from(child)).code).toBe("invalid_document");
  });

  it("limits depth", () => {
    expect(() =>
      parseRequestedDoc(Buffer.from(deepXml(XML_LIMITS.maxDepth))),
    ).not.toThrow(MydataInboundError);
    const err = parseError(Buffer.from(deepXml(XML_LIMITS.maxDepth + 1)));
    expect(err.code).toBe("unsafe_xml");
    expect(parseError(Buffer.from(deepXml(4000))).code).toBe("unsafe_xml");
  });

  it("limits the element count", () => {
    const err = parseError(Buffer.from(wideXml(XML_LIMITS.maxElements + 10)));
    expect(err.code).toBe("unsafe_xml");
    // Parses a very wide page: over 5 seconds on a busy CI runner.
  }, 30_000);

  it("limits the body size before parsing", () => {
    const err = parseError(oversizedBuffer(XML_LIMITS.maxBytes + 1));
    expect(err.code).toBe("too_large");
  });

  it("does not count indentation between many children as text", () => {
    const one = "<invoice/>";
    const pad = "\n      ";
    const body = `<RequestedDoc xmlns="${NS}"><invoicesDoc>${(pad + one).repeat(2000)}\n</invoicesDoc></RequestedDoc>`;
    const page = parseRequestedDoc(Buffer.from(body));
    expect(page.rejected).toHaveLength(2000);
  });

  describe("an over-long text value", () => {
    const single = () => fixture("single-invoice-no-list.xml").toString("utf8");
    const long = (n = XML_LIMITS.maxTextLength * 3) => "9".repeat(n);

    it("is cut at the cap and spoils only its own field", () => {
      const xml = single().replace(
        "<country>GR</country>",
        `<country>GR</country><name>${"é".repeat(XML_LIMITS.maxTextLength * 3)}</name>`,
      );
      const page = parseRequestedDoc(Buffer.from(xml));
      expect(page.rejected).toEqual([]);
      expect(page.invoices).toHaveLength(1);
      expect(page.invoices[0].issuer?.name).toHaveLength(
        XML_LIMITS.maxTextLength,
      );
    });

    it("never leaves half a surrogate pair at the cut", () => {
      const name = "a".repeat(XML_LIMITS.maxTextLength - 1) + "😀";
      const xml = single().replace(
        "<country>GR</country>",
        `<country>GR</country><name>${name}</name>`,
      );
      const got = parseRequestedDoc(Buffer.from(xml)).invoices[0].issuer?.name;
      expect(got).toHaveLength(XML_LIMITS.maxTextLength - 1);
    });

    it("rejects only the document whose MARK is over-long", () => {
      const bad = single().replace(
        "<mark>999000000030</mark>",
        `<mark>${long()}</mark>`,
      );
      const good = single().replace(
        "<mark>999000000030</mark>",
        "<mark>999000000031</mark>",
      );
      const both = bad.replace(
        "</invoicesDoc>",
        good.slice(good.indexOf("<invoice>"), good.indexOf("</invoicesDoc>")) +
          "</invoicesDoc>",
      );
      const page = parseRequestedDoc(Buffer.from(both));
      expect(page.invoices.map((i) => i.mark)).toEqual(["999000000031"]);
      expect(page.rejected).toHaveLength(1);
    });

    it("rejects only the document whose date is over-long", () => {
      const xml = single().replace(
        "<issueDate>2025-06-01</issueDate>",
        `<issueDate>2025-06-01${long()}</issueDate>`,
      );
      const page = parseRequestedDoc(Buffer.from(xml));
      expect(page.invoices).toEqual([]);
      expect(page.rejected).toHaveLength(1);
    });
  });

  it("rejects a declared non-UTF-8 encoding and invalid UTF-8 bytes", () => {
    const declared = `<?xml version="1.0" encoding="ISO-8859-1"?><RequestedDoc xmlns="${NS}"/>`;
    expect(parseError(Buffer.from(declared)).code).toBe("unsupported_encoding");
    const bad = Buffer.concat([
      Buffer.from(`<RequestedDoc xmlns="${NS}"><x>`),
      Buffer.from([0xff, 0xfe, 0xfd]),
      Buffer.from("</x></RequestedDoc>"),
    ]);
    expect(parseError(bad).code).toBe("unsupported_encoding");
  });

  it("rejects other processing instructions and malformed input", () => {
    const pi = `<?xml-stylesheet href="x"?><RequestedDoc xmlns="${NS}"/>`;
    expect(parseError(Buffer.from(pi)).code).toBe("unsafe_xml");
    expect(parseError(Buffer.from("")).code).toBe("not_xml");
    expect(
      parseError(Buffer.from("<html><body>gateway</body></html>")).code,
    ).toBe("invalid_document");
    expect(parseError(Buffer.from("not xml at all")).code).toBe("not_xml");
  });

  it("does not let a __proto__ element touch Object.prototype", () => {
    const page = parseRequestedDoc(fixture("bad-proto-element.xml"));
    expect(page.invoices).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty("polluted");
  });
});

describe("parseRequestedDoc: per-record validation", () => {
  it("sets aside an invoice with a bad amount and keeps the rest", () => {
    const page = parseRequestedDoc(fixture("bad-amount-comma.xml"));
    expect(page.invoices.map((i) => i.mark)).toEqual(["999000000041"]);
    expect(page.rejected).toEqual([
      {
        list: "invoices",
        index: 0,
        mark: "999000000040",
        paths: ["invoiceSummary.totalGrossValue"],
        reasons: ["not_number"],
        issueDate: "2025-06-02",
      },
    ]);
  });

  it("sets aside an invoice without a MARK and reports mark null", () => {
    const page = parseRequestedDoc(fixture("bad-missing-mark.xml"));
    expect(page.invoices.map((i) => i.mark)).toEqual(["999000000041"]);
    expect(page.rejected).toEqual([
      {
        list: "invoices",
        index: 0,
        mark: null,
        paths: ["mark"],
        reasons: [null],
        issueDate: "2025-06-02",
      },
    ]);
  });

  const base = fixture("single-invoice-no-list.xml").toString("utf8");
  it.each([
    ["12,5", "totalGrossValue"],
    ["1e2", "totalGrossValue"],
    ["-1", "totalGrossValue"],
    ["1.005", "totalGrossValue"],
  ])("rejects the amount %s", (value, field) => {
    const xml = base.replace(
      "<totalGrossValue>12.40</totalGrossValue>",
      `<${field}>${value}</${field}>`,
    );
    const page = parseRequestedDoc(Buffer.from(xml));
    expect(page.invoices).toEqual([]);
    expect(page.rejected[0].paths).toEqual([`invoiceSummary.${field}`]);
  });

  it("rejects an invalid date and a malformed invoice type", () => {
    const badDate = base.replace("2025-06-01", "2025-02-31");
    expect(parseRequestedDoc(Buffer.from(badDate)).rejected[0].paths).toEqual([
      "invoiceHeader.issueDate",
    ]);
    const badType = base.replace("<invoiceType>1.1", "<invoiceType>abc");
    expect(parseRequestedDoc(Buffer.from(badType)).rejected[0].paths).toEqual([
      "invoiceHeader.invoiceType",
    ]);
  });

  it("accepts a well-formed invoice type that is not in the XSD list", () => {
    const xml = base.replace("<invoiceType>1.1", "<invoiceType>99.9");
    const page = parseRequestedDoc(Buffer.from(xml));
    expect(page.rejected).toEqual([]);
    expect(page.invoices[0].invoiceHeader.invoiceType).toBe("99.9");
  });

  it("ignores unknown extra elements in an allowed namespace", () => {
    const xml = base
      .replace("<qrCodeUrl>", "<qrCodeUrl>")
      .replace(
        "</invoiceSummary>",
        "</invoiceSummary><futureField>x</futureField>",
      );
    const page = parseRequestedDoc(Buffer.from(xml));
    expect(page.rejected).toEqual([]);
    expect(page.invoices).toHaveLength(1);
  });

  it("keeps 49 good invoices when one has a bad amount", () => {
    const one = base.slice(
      base.indexOf("<invoice>"),
      base.indexOf("</invoice>") + "</invoice>".length,
    );
    const items = Array.from({ length: 50 }, (_, i) =>
      one
        .replace("999000000030", String(999000000100 + i))
        .replace(
          "<totalGrossValue>12.40",
          i === 7 ? "<totalGrossValue>1.005" : "<totalGrossValue>12.40",
        ),
    );
    const xml = `<RequestedDoc xmlns="${NS}"><invoicesDoc>${items.join("")}</invoicesDoc></RequestedDoc>`;
    const page = parseRequestedDoc(Buffer.from(xml));
    expect(page.invoices).toHaveLength(49);
    expect(page.rejected).toHaveLength(1);
    expect(page.rejected[0]).toMatchObject({ index: 7, mark: "999000000107" });
  });

  it("rejects an empty continuation key and accepts a blank token element", () => {
    const empty = `<RequestedDoc xmlns="${NS}"><continuationToken><nextPartitionKey></nextPartitionKey><nextRowKey>r</nextRowKey></continuationToken></RequestedDoc>`;
    expect(parseError(Buffer.from(empty)).code).toBe("invalid_document");
    const blank = `<RequestedDoc xmlns="${NS}"><continuationToken/></RequestedDoc>`;
    expect(parseRequestedDoc(Buffer.from(blank)).continuation).toBeNull();
  });
});

describe("parseRequestedDoc: errors hold no body content", () => {
  const MARKER = "LEAKMARKER";
  const VAT = "000000007";

  it("keeps markers, VAT ids and names out of every error surface", () => {
    const cases = [
      "bad-doctype.xml",
      "bad-undefined-entity.xml",
      "bad-wrong-namespace.xml",
      "bad-unclosed.xml",
      "bad-half-token.xml",
      "response-error-104.xml",
    ];
    for (const name of cases) {
      const surface = leakSurface(parseError(fixture(name)));
      expect(surface).not.toContain(MARKER);
      expect(surface).not.toContain(VAT);
    }
    const planted = Buffer.from(
      `<RequestedDoc xmlns="${NS}"><${MARKER}xyz xmlns="http://example.test/${MARKER}">${MARKER}</${MARKER}xyz></RequestedDoc>`,
    );
    const surface = leakSurface(parseError(planted));
    expect(surface).not.toContain(MARKER);
  });

  it("keeps values out of rejected records", () => {
    const page = parseRequestedDoc(fixture("bad-amount-comma.xml"));
    const surface = JSON.stringify(page.rejected);
    expect(surface).not.toContain("12,5");
    expect(surface).not.toContain(MARKER);
    expect(surface).not.toContain(VAT);
  });
});
