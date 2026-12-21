import { describe, it, expect, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRequestedDoc } from "@opentab/country-gr/mydata";
import { MydataInboundError } from "@opentab/country-gr/mydata";
import { toSourceRecord } from "../lib/country/providers/gr/integrations/mydata/inbound/mapper";
import { XML_LIMITS } from "@opentab/country-gr/mydata";
import {
  fixture,
  invoiceXml,
  invoicePage,
} from "../../../packages/country-gr/test/fixtures/mydata/builders";

// These tests parse very large pages, which takes longer on a busy CI runner.
vi.setConfig({ testTimeout: 30_000 });

const SECRET = "PLANTED-BODY-TEXT";

function leakSurface(err: unknown): string {
  const e = err as Error;
  return [
    e.message,
    String(e),
    JSON.stringify(e),
    e.stack ?? "",
    String((e as { cause?: unknown }).cause ?? ""),
  ].join("\n");
}

/** Every MARK field: where it sits in a fixture, and the list it belongs to. */
const MARK_FIELDS = [
  {
    field: "cancelledByMark",
    file: "received-page-2.xml",
    from: "<cancelledByMark>999000000004</cancelledByMark>",
    list: "invoices",
    path: "cancelledByMark",
  },
  {
    field: "correlatedInvoices",
    file: "received-page-2.xml",
    from: "<correlatedInvoices>999000000001</correlatedInvoices>",
    list: "invoices",
    path: "invoiceHeader.correlatedInvoices[0]",
  },
  {
    field: "cancelled invoiceMark",
    file: "events-only.xml",
    from: "<invoiceMark>999000000020</invoiceMark>",
    list: "cancelledInvoices",
    path: "invoiceMark",
  },
  {
    field: "cancellationMark",
    file: "events-only.xml",
    from: "<cancellationMark>999000000021</cancellationMark>",
    list: "cancelledInvoices",
    path: "cancellationMark",
  },
  {
    field: "income invoiceMark",
    file: "events-only.xml",
    from: "<icls:invoiceMark>999000000022</icls:invoiceMark>",
    list: "incomeClassifications",
    path: "invoiceMark",
  },
  {
    field: "income classificationMark",
    file: "events-only.xml",
    from: "<icls:classificationMark>999000000023</icls:classificationMark>",
    list: "incomeClassifications",
    path: "classificationMark",
  },
  {
    field: "expenses invoiceMark",
    file: "events-only.xml",
    from: "<ecls:invoiceMark>999000000024</ecls:invoiceMark>",
    list: "expensesClassifications",
    path: "invoiceMark",
  },
  {
    field: "expenses classificationMark",
    file: "events-only.xml",
    from: "<ecls:classificationMark>999000000025</ecls:classificationMark>",
    list: "expensesClassifications",
    path: "classificationMark",
  },
  {
    field: "payment invoiceMark",
    file: "events-only.xml",
    from: "<pm:invoiceMark>999000000026</pm:invoiceMark>",
    list: "paymentMethods",
    path: "invoiceMark",
  },
  {
    field: "paymentMethodMark",
    file: "events-only.xml",
    from: "<pm:paymentMethodMark>999000000027</pm:paymentMethodMark>",
    list: "paymentMethods",
    path: "paymentMethodMark",
  },
];

describe("non-numeric MARK values reject only their record", () => {
  it.each(MARK_FIELDS)(
    "$field: the record is rejected with schema paths, the page survives",
    ({ file, from, list, path }) => {
      const src = fixture(file).toString("utf8");
      expect(src).toContain(from);
      const bad = from.replace(/>[0-9]+</, `>${SECRET}<`);
      const page = parseRequestedDoc(Buffer.from(src.replace(from, bad)));
      const hit = page.rejected.filter((r) => r.list === list);
      expect(hit).toHaveLength(1);
      expect(hit[0].paths).toContain(path);
      expect(JSON.stringify(page.rejected)).not.toContain(SECRET);
    },
  );

  it("the invoice mark itself: other records on the page survive", () => {
    const page = parseRequestedDoc(
      invoicePage([
        invoiceXml("999000000001"),
        invoiceXml("x", { markXml: SECRET }),
        invoiceXml("999000000003"),
      ]),
    );
    expect(page.invoices.map((i) => i.mark)).toEqual([
      "999000000001",
      "999000000003",
    ]);
    expect(page.rejected).toEqual([
      {
        list: "invoices",
        index: 1,
        mark: null,
        paths: ["mark"],
        reasons: [null],
        issueDate: "2025-03-14",
      },
    ]);
  });

  it.each(["", " ", "-1", "1e3", "١٢٣", "9".repeat(19), "9".repeat(40)])(
    "mark %j never throws a raw error",
    (value) => {
      const page = parseRequestedDoc(
        invoicePage([invoiceXml("1"), invoiceXml("2", { markXml: value })]),
      );
      expect(page.invoices.length).toBeGreaterThanOrEqual(1);
    },
  );
});

describe("page size", () => {
  it("parses a page of ordinary small invoices past the old 250,000-element cap", () => {
    const count = 9000; // about 30 elements each, so about 270,000 in all
    const body = invoicePage(
      Array.from({ length: count }, (_, i) => invoiceXml(String(1000 + i))),
    );
    expect(body.length).toBeLessThan(XML_LIMITS.maxBytes);
    const page = parseRequestedDoc(body);
    expect(page.invoices).toHaveLength(count);
    expect(page.rejected).toEqual([]);
  });
});

describe("XML 1.1 and control characters", () => {
  it("refuses an XML 1.1 document", () => {
    const body = invoicePage(
      [invoiceXml("1", { name: "a&#1;b" })],
      `<?xml version="1.1" encoding="UTF-8"?>`,
    );
    expect(() => parseRequestedDoc(body)).toThrow(MydataInboundError);
  });

  it("never lets a control character reach a value (XML 1.0)", () => {
    for (const ref of ["&#1;", "&#0;", "&#x1F;"]) {
      try {
        const page = parseRequestedDoc(
          invoicePage([invoiceXml("1", { name: `a${ref}b` })]),
        );
        expect(page.invoices[0].issuer?.name).not.toMatch(/[\u0000-\u0008]/);
      } catch (err) {
        expect(err).toBeInstanceOf(MydataInboundError);
      }
    }
  });
});

describe("mapper kind", () => {
  it.each([
    ["5.1", "credit_note"],
    ["5.2", "credit_note"],
    ["8.5", "credit_note"],
    ["11.4", "credit_note"],
    ["13.31", "credit_note"],
    ["14.31", "credit_note"],
    ["13.30", "invoice"],
    ["14.30", "invoice"],
    ["2.1", "invoice"],
  ])("type %s maps to %s", (type, kind) => {
    const [inv] = parseRequestedDoc(invoicePage([invoiceXml("1")])).invoices;
    inv.invoiceHeader.invoiceType = type;
    expect(toSourceRecord(inv, "received").kind).toBe(kind);
  });
});

describe("mapper truncation", () => {
  it("never leaves a lone surrogate and stays within the unit limit", () => {
    const name = "a".repeat(254) + "😀" + "tail";
    const page = parseRequestedDoc(invoicePage([invoiceXml("1", { name })]));
    const rec = toSourceRecord(page.invoices[0], "received");
    expect(rec.counterpartyName!.isWellFormed()).toBe(true);
    expect(rec.counterpartyName!.length).toBeLessThanOrEqual(255);
  });

  it("cuts the document number without splitting a pair", () => {
    const [inv] = parseRequestedDoc(invoicePage([invoiceXml("1")])).invoices;
    inv.invoiceHeader.aa = "b".repeat(99) + "😀" + "x";
    const rec = toSourceRecord(inv, "received");
    expect(rec.documentNumber!.isWellFormed()).toBe(true);
    expect(rec.documentNumber!.length).toBeLessThanOrEqual(100);
  });
});

describe("fuzz: every leaf of every good fixture", () => {
  const dir = join(
    __dirname,
    "..",
    "..",
    "..",
    "packages",
    "country-gr",
    "test",
    "fixtures",
    "mydata",
  );
  const files = readdirSync(dir).filter(
    (f) =>
      f.endsWith(".xml") && !f.startsWith("bad-") && !f.startsWith("response-"),
  );
  const nasty = [
    "",
    " ",
    SECRET,
    "-1",
    "1e3",
    "1.5",
    "9".repeat(40),
    "١٢٣",
    "0x1F",
    "2025-02-30",
    "😀",
    "a&#1;b",
    "\u0001",
  ];

  it("gives a parsed page or a MydataInboundError, with no body text", () => {
    const bad: string[] = [];
    let runs = 0;
    for (const file of files) {
      const src = readFileSync(join(dir, file), "utf8");
      const leaves = [
        ...src.matchAll(/(<([A-Za-z0-9:]+)(?:\s[^>]*)?>)([^<>]*)(<\/\2>)/g),
      ];
      for (const m of leaves) {
        const start = m.index! + m[1].length;
        for (const value of nasty) {
          runs++;
          const body = Buffer.from(
            src.slice(0, start) + value + src.slice(start + m[3].length),
          );
          try {
            parseRequestedDoc(body);
          } catch (err) {
            if (!(err instanceof MydataInboundError)) {
              bad.push(`${file} <${m[2]}> ${JSON.stringify(value)}`);
            } else if (leakSurface(err).includes(SECRET)) {
              bad.push(`leak ${file} <${m[2]}>`);
            }
          }
        }
      }
    }
    expect(runs).toBeGreaterThan(1000);
    expect(bad).toEqual([]);
  });
});
