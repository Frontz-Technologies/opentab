import { describe, it, expect, vi, beforeEach } from "vitest";

const { pagesMock } = vi.hoisted(() => ({ pagesMock: vi.fn() }));

vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  iteratePages: pagesMock,
}));

import { findSentInvoice } from "../lib/country/providers/gr/integrations/mydata/inbound/find-sent";
import { MydataInboundError } from "@opentab/country-gr/mydata";

const config = {
  aadeUserId: "test-user",
  subscriptionKey: "test-key",
  environment: "sandbox" as const,
};
const expected = {
  series: "INV",
  aa: "INV-0007",
  issueDate: "2025-03-14",
  invoiceType: "2.1",
  issuerVatNumber: "000000001",
  total: "124.00",
};
const invoice = {
  mark: "400000000001",
  invoiceHeader: {
    series: "INV",
    aa: "INV-0007",
    issueDate: "2025-03-14",
    invoiceType: "2.1",
  },
  issuer: { vatNumber: "000000001" },
  invoiceSummary: { totalGrossValue: "124.00" },
};
const emptyPage = { continuation: null, invoices: [], rejected: [] };
const more = { nextPartitionKey: "a", nextRowKey: "b" };

function pages(list: unknown[]) {
  return async function* () {
    for (const p of list) yield p;
  };
}

beforeEach(() => pagesMock.mockReset());

describe("findSentInvoice", () => {
  it("asks for the issue date only, from MARK 0, at most 10 pages", async () => {
    pagesMock.mockImplementation(pages([emptyPage]));
    await findSentInvoice(config, expected);
    expect(pagesMock).toHaveBeenCalledWith(
      expect.anything(),
      config,
      "RequestTransmittedDocs",
      { mark: "0", dateFrom: "2025-03-14", dateTo: "2025-03-14" },
      { maxPages: 10 },
    );
  });

  it("returns the MARK of a match", async () => {
    pagesMock.mockImplementation(
      pages([{ ...emptyPage, invoices: [invoice] }]),
    );
    expect(await findSentInvoice(config, expected)).toEqual({
      state: "found",
      externalId: "400000000001",
    });
  });

  it("is not_found when all pages were read", async () => {
    pagesMock.mockImplementation(pages([emptyPage]));
    expect(await findSentInvoice(config, expected)).toEqual({
      state: "not_found",
    });
  });

  it("is unknown when pages are left after the page cap", async () => {
    pagesMock.mockImplementation(pages([{ ...emptyPage, continuation: more }]));
    expect(await findSentInvoice(config, expected)).toEqual({
      state: "unknown",
    });
  });

  it("stops after two minutes and is unknown", async () => {
    const read = vi.fn();
    pagesMock.mockImplementation(async function* () {
      for (let i = 0; i < 5; i++) {
        read();
        yield { ...emptyPage, continuation: more };
      }
    });
    let t = 0;
    const result = await findSentInvoice(config, expected, () => (t += 61_000));
    expect(result).toEqual({ state: "unknown" });
    expect(read.mock.calls.length).toBeLessThan(5);
  });

  it("is unknown when myDATA cannot be read", async () => {
    pagesMock.mockImplementation(async function* () {
      throw new MydataInboundError("timeout");
    });
    expect(await findSentInvoice(config, expected)).toEqual({
      state: "unknown",
    });
  });

  it("keeps a match found before a later page failed", async () => {
    pagesMock.mockImplementation(async function* () {
      yield { ...emptyPage, invoices: [invoice], continuation: more };
      throw new MydataInboundError("server_error");
    });
    expect(await findSentInvoice(config, expected)).toMatchObject({
      state: "found",
    });
  });
});
