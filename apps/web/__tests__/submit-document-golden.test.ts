/**
 * The XML myDATA receives for stored documents, through `submitDocument`,
 * `document-input.ts` and the real Greek mapping. The expected XML is written
 * by hand, never copied from the output. The transport is a mock: nothing here
 * contacts a tax authority, and a real host fails the test.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationCredentials,
  organisations,
} from "@opentab/db/schema";
import { buildInvoicesDoc } from "@opentab/country-gr/mydata";
import { inOrg } from "@/lib/tenancy";
import {
  createDocument,
  createDocumentLink,
  type NewDocument,
} from "@/lib/books";
import { asApp } from "./books/writer-fixtures";

const { getProviderMock, sendMock, sent } = vi.hoisted(() => ({
  getProviderMock: vi.fn(),
  sendMock: vi.fn(),
  sent: [] as string[],
}));
vi.mock("@/lib/db", () => ({
  get db(): never {
    throw new Error("the shared db must not be used by submitDocument");
  },
}));
vi.mock("@/lib/country/provider", () => ({
  getCountryProvider: getProviderMock,
}));
vi.mock("../lib/country/providers/gr/integrations/mydata/encryption", () => ({
  decrypt: (v: string) => v,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: class {
    sendInvoices = sendMock;
  },
}));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
vi.stubGlobal(
  "fetch",
  vi.fn(() => {
    throw new Error("a real host was called");
  }),
);

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";
import { submitDocument } from "../lib/country/submit-document";

const PARENT_MARK = "400000000000001";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgId = randomUUID();
  await db.insert(organisations).values({
    id: orgId,
    name: "Org",
    slug: `o-${orgId}`,
    timeZone: "Europe/Athens",
    defaultCurrency: "EUR",
    countryCode: "GR",
    taxId: "123456789",
  });
  await db.insert(countryIntegrationCredentials).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    configJson: {
      aadeUserId: "test-user",
      subscriptionKey: "test-key",
      environment: "sandbox",
    },
    isActive: true,
  });
  let mark = 0;
  sendMock.mockImplementation(
    async (invoices: Parameters<typeof buildInvoicesDoc>[0]) => {
      const xml = buildInvoicesDoc(invoices);
      sent.push(xml);
      mark += 1;
      return {
        results: [
          {
            statusCode: "Success",
            invoiceMark: `40000000000000${mark}`,
            invoiceUid: "UID",
          },
        ],
        requestXml: xml,
        responseXml: "<r/>",
      };
    },
  );
  getProviderMock.mockReturnValue({
    code: "GR",
    integrations: [MydataIntegration],
  });
});
afterAll(() => teardown());

async function newContact() {
  const [contact] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Live name, never sent" })
    .returning({ id: contacts.id });
  return contact.id;
}

async function issue(number: string, over: Partial<NewDocument>) {
  const input = {
    orgId,
    kind: "invoice",
    origin: "import",
    status: "issued",
    contactId: over.contactId ?? (await newContact()),
    number,
    issueDate: "2026-02-10",
    currencyCode: "EUR",
    exchangeRate: "1",
    ...over,
  } as NewDocument;
  return (await asApp(db, orgId, (tx) => createDocument(tx, input))).id;
}

async function xmlOf(documentId: string) {
  sent.length = 0;
  const results = await submitDocument(
    { orgId, documentId, userId: null },
    { inOrg: (id, fn, o) => inOrg(id, fn, { ...o, base: db }) },
  );
  expect(results).toMatchObject([{ ok: true }]);
  expect(sent).toHaveLength(1);
  return sent[0];
}

const goods = (
  quantity: string,
  unitPrice: string,
  rate: string,
  extra: { categoryCode?: string; exemptionReasonCode?: string } = {},
) => ({
  name: "Goods",
  quantity,
  unitPrice,
  taxes: [{ taxType: "vat" as const, categoryCode: "S", rate, ...extra }],
});

const greekClient = {
  counterpartyName: "Alpha Trading SA",
  counterpartyTaxId: "987654321",
  counterpartyCountry: "GR",
};

const HEAD = `<?xml version="1.0" encoding="UTF-8"?>
<InvoicesDoc xmlns="http://www.aade.gr/myDATA/invoice/v1.0"
             xmlns:icls="http://www.aade.gr/myDATA/incomeClassificaton/v1.0">
  <invoice>
    <issuer>
      <vatNumber>123456789</vatNumber>
      <country>GR</country>
      <branch>0</branch>
    </issuer>`;

const classified = (type: string, category: string, amount: string) => `
      <incomeClassification>
        <icls:classificationType>${type}</icls:classificationType>
        <icls:classificationCategory>${category}</icls:classificationCategory>
        <icls:amount>${amount}</icls:amount>
      </incomeClassification>`;

const summary = (
  net: string,
  vat: string,
  gross: string,
  classification: string,
) => `
    <invoiceSummary>
      <totalNetValue>${net}</totalNetValue>
      <totalVatAmount>${vat}</totalVatAmount>
      <totalWithheldAmount>0.00</totalWithheldAmount>
      <totalFeesAmount>0.00</totalFeesAmount>
      <totalStampDutyAmount>0.00</totalStampDutyAmount>
      <totalOtherTaxesAmount>0.00</totalOtherTaxesAmount>
      <totalDeductionsAmount>0.00</totalDeductionsAmount>
      <totalGrossValue>${gross}</totalGrossValue>${classification}
    </invoiceSummary>
  </invoice>
</InvoicesDoc>`;

const greekHeader = (
  series: string,
  number: string,
  type: string,
  after = "",
) => `
    <counterpart>
      <vatNumber>987654321</vatNumber>
      <country>GR</country>
      <branch>0</branch>
    </counterpart>
    <invoiceHeader>
      <series>${series}</series>
      <aa>${number}</aa>
      <issueDate>2026-02-10</issueDate>
      <invoiceType>${type}</invoiceType>
      <currency>EUR</currency>${after}
    </invoiceHeader>`;

const payment = (amount: string) => `
    <paymentMethods>
      <paymentMethodDetail>
        <type>5</type>
        <amount>${amount}</amount>
      </paymentMethodDetail>
    </paymentMethods>`;

const detail = (
  line: number,
  net: string,
  category: number,
  vat: string,
  classification: string,
  exemption = "",
) => `
    <invoiceDetails>
      <lineNumber>${line}</lineNumber>
      <netValue>${net}</netValue>
      <vatCategory>${category}</vatCategory>
      <vatAmount>${vat}</vatAmount>${exemption}${classification}
    </invoiceDetails>`;

// 2 x 85.00 = 170.00, VAT 24% = 40.80
// 3 x 14.40 =  43.20, VAT 13% =  5.616, so 5.62
// 1.5 x 6.20 =  9.30, VAT  6% =  0.558, so 0.56
// net 222.50, VAT 46.98, gross 269.48
describe("myDATA XML of a stored document", () => {
  let parent: string;
  let client: string;

  it("several rates, a Greek client", async () => {
    client = await newContact();
    parent = await issue("INV-2026-0007", {
      ...greekClient,
      contactId: client,
      content: {
        mode: "computed",
        lines: [
          goods("2", "85.00", "24"),
          goods("3", "14.40", "13"),
          goods("1.5", "6.20", "6"),
        ],
      },
    });
    const own = (amount: string) =>
      classified("E3_561_001", "category1_1", amount);
    expect(await xmlOf(parent)).toBe(
      HEAD +
        greekHeader("INV", "INV-2026-0007", "1.1") +
        payment("269.48") +
        detail(1, "170.00", 1, "40.80", own("170.00")) +
        detail(2, "43.20", 2, "5.62", own("43.20")) +
        detail(3, "9.30", 3, "0.56", own("9.30")) +
        summary("222.50", "46.98", "269.48", own("222.50")),
    );
  });

  // 10 x 9.90 = 99.00 at 0%, intra-EU supply of goods: myDATA exemption 14
  it("0% with a reason, a client in another EU country", async () => {
    const id = await issue("INV-2026-0008", {
      counterpartyName: "Nordwind GmbH",
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "DE",
      counterpartyDetails: { postalCode: "10115", city: "Berlin" },
      content: {
        mode: "computed",
        lines: [
          goods("10", "9.90", "0", {
            categoryCode: "K",
            exemptionReasonCode: "VATEX-EU-IC",
          }),
        ],
      },
    });
    const eu = classified("E3_561_003", "category1_1", "99.00");
    expect(await xmlOf(id)).toBe(
      HEAD +
        `
    <counterpart>
      <vatNumber>123456789</vatNumber>
      <country>DE</country>
      <branch>0</branch>
      <name>Nordwind GmbH</name>
      <address>
        <postalCode>10115</postalCode>
        <city>Berlin</city>
      </address>
    </counterpart>
    <invoiceHeader>
      <series>INV</series>
      <aa>INV-2026-0008</aa>
      <issueDate>2026-02-10</issueDate>
      <invoiceType>1.2</invoiceType>
      <currency>EUR</currency>
    </invoiceHeader>` +
        payment("99.00") +
        detail(
          1,
          "99.00",
          7,
          "0.00",
          eu,
          `
      <vatExemptionCategory>14</vatExemptionCategory>`,
        ) +
        summary("99.00", "0.00", "99.00", eu),
    );
  });

  // 1 x 85.00 = 85.00, VAT 24% = 20.40, gross 105.40
  it("a credit note names the MARK of the invoice it credits", async () => {
    const id = await issue("CN-2026-0001", {
      ...greekClient,
      contactId: client,
      kind: "credit_note",
      reason: "return",
      content: { mode: "computed", lines: [goods("1", "85.00", "24")] },
    });
    await asApp(db, orgId, (tx) =>
      createDocumentLink(tx, {
        orgId,
        fromDocumentId: id,
        toDocumentId: parent,
        type: "credits",
        amount: "105.40",
      }),
    );
    const credit = classified("E3_561_001", "category1_3", "85.00");
    expect(await xmlOf(id)).toBe(
      HEAD +
        greekHeader(
          "CN",
          "CN-2026-0001",
          "5.1",
          `
      <correlatedInvoices>${PARENT_MARK}</correlatedInvoices>`,
        ) +
        payment("105.40") +
        detail(1, "85.00", 1, "20.40", credit) +
        summary("85.00", "20.40", "105.40", credit),
    );
  });
});
