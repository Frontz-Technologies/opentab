import { describe, it, expect } from "vitest";
import {
  buildRequestQuery,
  toMydataDate,
} from "../lib/country/providers/gr/integrations/mydata/inbound/request-query";
import { MydataInboundError } from "../lib/country/providers/gr/integrations/mydata/inbound/errors";
import { parseRetryAfter } from "../lib/country/providers/gr/integrations/mydata/inbound/retry-after";

function rejects(query: Parameters<typeof buildRequestQuery>[0]) {
  try {
    buildRequestQuery(query);
  } catch (err) {
    expect(err).toBeInstanceOf(MydataInboundError);
    expect((err as MydataInboundError).code).toBe("invalid_query");
    return;
  }
  throw new Error("expected invalid_query");
}

describe("buildRequestQuery: valid", () => {
  it("builds the minimal query", () => {
    expect(buildRequestQuery({ mark: "0" })).toBe("mark=0");
  });

  it("keeps a MARK above 2^53 unchanged, up to 2^63-1", () => {
    expect(buildRequestQuery({ mark: "9990000000000001" })).toBe(
      "mark=9990000000000001",
    );
    expect(buildRequestQuery({ mark: "9223372036854775807" })).toBe(
      "mark=9223372036854775807",
    );
  });

  it("sends dates as dd/MM/yyyy", () => {
    const qs = buildRequestQuery({
      mark: "0",
      dateFrom: "2025-01-05",
      dateTo: "2025-01-31",
    });
    const params = new URLSearchParams(qs);
    expect(params.get("dateFrom")).toBe("05/01/2025");
    expect(params.get("dateTo")).toBe("31/01/2025");
    expect(toMydataDate("2025-01-31")).toBe("31/01/2025");
    expect(toMydataDate("2024-02-29")).toBe("29/02/2024");
  });

  it("accepts optional filters", () => {
    const params = new URLSearchParams(
      buildRequestQuery({
        mark: "5",
        maxMark: "900",
        invType: "2.1",
        entityVatNumber: "000000001",
      }),
    );
    expect(params.get("maxMark")).toBe("900");
    expect(params.get("invType")).toBe("2.1");
    expect(params.get("entityVatNumber")).toBe("000000001");
  });

  it("encodes continuation keys and sends them unchanged", () => {
    const keys = ["a+b/c=d&e%f g", "&mark=0", "ключ"];
    for (const key of keys) {
      const qs = buildRequestQuery({
        mark: "0",
        continuation: { nextPartitionKey: key, nextRowKey: key },
      });
      const params = new URLSearchParams(qs);
      expect(params.get("nextPartitionKey")).toBe(key);
      expect(params.get("nextRowKey")).toBe(key);
      expect(params.getAll("mark")).toEqual(["0"]);
    }
  });
});

describe("buildRequestQuery: invalid", () => {
  it.each([
    ["non-numeric mark", { mark: "abc" }],
    ["empty mark", { mark: "" }],
    ["negative mark", { mark: "-1" }],
    ["decimal mark", { mark: "1.5" }],
    ["20 digit mark", { mark: "12345678901234567890" }],
    ["mark above 2^63-1", { mark: "9223372036854775808" }],
    ["bad maxMark", { mark: "0", maxMark: "9223372036854775808" }],
    ["31 February", { mark: "0", dateFrom: "2025-02-31" }],
    ["unpadded date", { mark: "0", dateFrom: "2025-1-5" }],
    ["dd/MM/yyyy input", { mark: "0", dateTo: "31/01/2025" }],
    [
      "dateFrom after dateTo",
      { mark: "0", dateFrom: "2025-02-01", dateTo: "2025-01-31" },
    ],
    ["bad invType", { mark: "0", invType: "2.1.1" }],
    ["bad invType text", { mark: "0", invType: "x" }],
    ["short VAT number", { mark: "0", entityVatNumber: "12345678" }],
    ["VAT number with letters", { mark: "0", entityVatNumber: "12345678a" }],
  ])("rejects %s", (_name, query) => {
    rejects(query);
  });

  it("rejects half or bad continuation keys", () => {
    rejects({
      mark: "0",
      continuation: { nextPartitionKey: "a" } as never,
    });
    rejects({
      mark: "0",
      continuation: { nextPartitionKey: "", nextRowKey: "b" },
    });
    rejects({
      mark: "0",
      continuation: {
        nextPartitionKey: "a".repeat(1025),
        nextRowKey: "b",
      },
    });
    rejects({
      mark: "0",
      continuation: { nextPartitionKey: "a\nb", nextRowKey: "b" },
    });
  });

  it("accepts a key of exactly 1024 characters", () => {
    expect(() =>
      buildRequestQuery({
        mark: "0",
        continuation: {
          nextPartitionKey: "a".repeat(1024),
          nextRowKey: "b",
        },
      }),
    ).not.toThrow();
  });
});

describe("parseRetryAfter", () => {
  const now = Date.parse("2025-01-01T00:00:00Z");
  it("reads seconds", () => {
    expect(parseRetryAfter("5", now)).toBe(5000);
    expect(parseRetryAfter("0", now)).toBe(0);
  });
  it("reads an HTTP date and floors a past date at 0", () => {
    expect(parseRetryAfter("Wed, 01 Jan 2025 00:00:30 GMT", now)).toBe(30_000);
    expect(parseRetryAfter("Tue, 31 Dec 2024 00:00:00 GMT", now)).toBe(0);
  });
  it("gives null for garbage, negatives and blanks", () => {
    for (const v of ["abc", "-5", "1.5", "", "  ", undefined, "99999999999"]) {
      expect(parseRetryAfter(v, now)).toBeNull();
    }
  });
});
