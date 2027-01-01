import { describe, it, expect, vi, beforeEach } from "vitest";

const { cancelMock, pagesMock, creds } = vi.hoisted(() => ({
  cancelMock: vi.fn(),
  pagesMock: vi.fn(),
  creds: { key: "k", environment: "sandbox" },
}));

vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  iteratePages: pagesMock,
  MyDataClient: class {
    cancelInvoice = cancelMock;
  },
}));
vi.mock(
  "../lib/country/providers/gr/integrations/mydata/inbound/credentials",
  async (orig) => ({
    ...(await orig<object>()),
    decryptCredentials: () => ({
      aadeUserId: "u",
      subscriptionKey: creds.key,
      environment: creds.environment,
    }),
  }),
);

import { MydataIntegration } from "../lib/country/providers/gr/integrations/mydata";

const ctx = { externalId: "400000000007", orgId: "o", credentials: "x" };
const refused = {
  result: {
    statusCode: "ValidationError",
    errors: [
      { message: "cannot be cancelled because of being already cancelled" },
    ],
  },
  responseXml: "<r/>",
};
const page = (invoices: unknown[]) =>
  async function* () {
    yield { continuation: null, invoices, rejected: [] };
  };

beforeEach(() => {
  cancelMock.mockReset();
  pagesMock.mockReset();
});

describe("myDATA cancel after a refusal", () => {
  it("is done when the authority lists the invoice as cancelled (an earlier try got through)", async () => {
    cancelMock.mockResolvedValue(refused);
    pagesMock.mockImplementation(
      page([{ mark: "400000000007", cancelledByMark: "400000000009" }]),
    );
    expect(await MydataIntegration.cancel!(ctx)).toMatchObject({ ok: true });
    expect(pagesMock.mock.calls[0][3]).toEqual({
      mark: "400000000006",
      maxMark: "400000000008",
    });
  });

  it("F-4: a neighbouring mark that is cancelled does not count", async () => {
    cancelMock.mockResolvedValue(refused);
    pagesMock.mockImplementation(
      page([
        { mark: "400000000006", cancelledByMark: "400000000009" },
        { mark: "400000000007" },
        { mark: "400000000008", cancelledByMark: "400000000010" },
      ]),
    );
    expect(await MydataIntegration.cancel!(ctx)).toMatchObject({ ok: false });
  });

  it("stays refused when the invoice is not listed as cancelled", async () => {
    cancelMock.mockResolvedValue(refused);
    pagesMock.mockImplementation(page([{ mark: "400000000007" }]));
    expect(await MydataIntegration.cancel!(ctx)).toMatchObject({ ok: false });
  });

  it("F-4: a cancel that throws asks too: it may have got through", async () => {
    cancelMock.mockRejectedValue(new Error("down"));
    pagesMock.mockImplementation(
      page([{ mark: "400000000007", cancelledByMark: "400000000009" }]),
    );
    expect(await MydataIntegration.cancel!(ctx)).toMatchObject({ ok: true });
    expect(pagesMock).toHaveBeenCalledTimes(1);
  });

  it("stays refused when the check itself fails", async () => {
    cancelMock.mockResolvedValue(refused);
    pagesMock.mockImplementation(() => {
      throw new Error("down");
    });
    expect(await MydataIntegration.cancel!(ctx)).toMatchObject({ ok: false });
  });

  it("asks nothing after a success", async () => {
    cancelMock.mockResolvedValue({
      result: { statusCode: "Success", invoiceMark: "400000000010" },
      responseXml: "<r/>",
    });
    expect(await MydataIntegration.cancel!(ctx)).toMatchObject({ ok: true });
    expect(pagesMock).not.toHaveBeenCalled();
  });
});

describe("myDATA lookup of a sent invoice: not found only when it could be found", () => {
  const input = (
    over: { orgTaxId?: string | null; number?: string; date?: string } = {},
  ) =>
    ({
      orgId: "o",
      orgTaxId: "orgTaxId" in over ? over.orgTaxId : "000000001",
      credentials: "x",
      invoice: {
        invoiceNumber: over.number ?? "INV-0007",
        issueDate: over.date ?? "2026-02-10",
        contactCountryCode: "GR",
      },
      items: [],
    }) as unknown as Parameters<
      NonNullable<typeof MydataIntegration.findSent>
    >[0];

  it("no organisation tax ID, number or date: unknown, no request", async () => {
    for (const bad of [{ orgTaxId: null }, { number: "" }, { date: "" }]) {
      expect(await MydataIntegration.findSent!(input(bad))).toEqual({
        state: "unknown",
      });
    }
    expect(pagesMock).not.toHaveBeenCalled();
  });

  it("an answer with a page missing is unknown, never not found", async () => {
    pagesMock.mockImplementation(async function* () {
      yield {
        continuation: { nextPartitionKey: "a", nextRowKey: "b" },
        invoices: [],
        rejected: [],
      };
    });
    expect(await MydataIntegration.findSent!(input())).toEqual({
      state: "unknown",
    });
    pagesMock.mockImplementation(async function* () {});
    expect(await MydataIntegration.findSent!(input())).toEqual({
      state: "unknown",
    });
  });

  it("a complete answer without the invoice is not found", async () => {
    pagesMock.mockImplementation(page([]));
    expect(await MydataIntegration.findSent!(input())).toEqual({
      state: "not_found",
    });
  });
});

describe("myDATA account identity", () => {
  it("F-4: the environment is part of the account", () => {
    vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
    const sandbox = MydataIntegration.accountOf!("x");
    creds.environment = "production";
    const production = MydataIntegration.accountOf!("x");
    creds.environment = "sandbox";
    vi.unstubAllEnvs();
    expect(production).toMatch(/^production:/);
    expect(sandbox).toMatch(/^sandbox:/);
    expect(production!.split(":")[1]).toBe(sandbox!.split(":")[1]);
  });

  it("F-2: renewing the subscription key keeps the account; another server secret changes it", () => {
    vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
    creds.key = "first";
    const before = MydataIntegration.accountOf!("x");
    creds.key = "renewed";
    expect(MydataIntegration.accountOf!("x")).toBe(before);
    vi.stubEnv("ENCRYPTION_KEY", "b".repeat(64));
    expect(MydataIntegration.accountOf!("x")).not.toBe(before);
    vi.stubEnv("ENCRYPTION_KEY", "");
    expect(MydataIntegration.accountOf!("x")).toBeNull();
    vi.unstubAllEnvs();
  });

  it("names the environment and a keyed hash, never the user id or the key", () => {
    vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
    const account = MydataIntegration.accountOf!("x");
    expect(account).toMatch(/^sandbox:[0-9a-f]{16}$/);
    expect(account).not.toContain("u");
  });
});
