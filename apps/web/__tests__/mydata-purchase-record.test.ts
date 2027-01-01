import type { InboxItemSource } from "@opentab/db/schema";
import { describe, it, expect } from "vitest";
import {
  isPurchaseRecord,
  purchaseSupplierOf,
} from "../lib/country/providers/gr/integrations/mydata/inbound/purchase-record";

const TRANSMITTED = "mydata_transmitted";
const RECEIVED = "mydata_received";

function row(source: InboxItemSource, rawPayloadJson: unknown) {
  return { source, rawPayloadJson };
}

function payload(invoiceType: string, extra?: Record<string, unknown>) {
  return { invoiceHeader: { invoiceType }, ...extra };
}

describe("isPurchaseRecord", () => {
  const purchaseTypes = [
    "13.1",
    "13.2",
    "13.3",
    "13.4",
    "13.30",
    "13.31",
    "14.1",
    "14.2",
    "14.3",
    "14.4",
    "14.30",
    "14.31",
    "16.1",
  ];

  it.each(purchaseTypes)("is true for transmitted type %s", (type) => {
    expect(isPurchaseRecord(row(TRANSMITTED, payload(type)))).toBe(true);
  });

  it.each(["1.1", "2.1", "5.1", "11.1", "11.4", "14.5", "15.1"])(
    "is false for transmitted type %s",
    (type) => {
      expect(isPurchaseRecord(row(TRANSMITTED, payload(type)))).toBe(false);
    },
  );

  it("is false for a received source", () => {
    expect(isPurchaseRecord(row(RECEIVED, payload("14.2")))).toBe(false);
  });

  it.each([
    ["null", null],
    ["a string", "not an object"],
    ["no header", { foo: "bar" }],
    ["a numeric type", { invoiceHeader: { invoiceType: 14.2 } }],
  ])("is false for a payload that is %s", (_name, raw) => {
    expect(isPurchaseRecord(row(TRANSMITTED, raw))).toBe(false);
  });
});

describe("purchaseSupplierOf", () => {
  it("is the issuer, not the counterpart", () => {
    const r = row(
      TRANSMITTED,
      payload("14.2", {
        issuer: { name: "  Fictional Supplies Ltd ", vatNumber: "099999999" },
        counterpart: { name: "My Business", vatNumber: "088888888" },
      }),
    );
    expect(purchaseSupplierOf(r)).toEqual({
      name: "Fictional Supplies Ltd",
      taxId: "099999999",
    });
  });

  it("has no tax id when the issuer has no VAT number (13.x)", () => {
    const r = row(
      TRANSMITTED,
      payload("13.1", { issuer: { name: "Fictional Supplies Ltd" } }),
    );
    expect(purchaseSupplierOf(r)).toEqual({
      name: "Fictional Supplies Ltd",
      taxId: null,
    });
  });

  it("has empty parts when the issuer is missing", () => {
    expect(purchaseSupplierOf(row(TRANSMITTED, payload("14.2")))).toEqual({
      name: null,
      taxId: null,
    });
  });

  it("turns control characters into a space and cuts long names", () => {
    const r = row(
      TRANSMITTED,
      payload("14.2", {
        issuer: { name: "A\nB", vatNumber: "099999999" },
      }),
    );
    expect(purchaseSupplierOf(r)?.name).toBe("A B");
    const long = row(
      TRANSMITTED,
      payload("14.2", { issuer: { name: "x".repeat(300) } }),
    );
    expect(purchaseSupplierOf(long)?.name).toHaveLength(255);
  });

  it("is null for a sale and for a received record", () => {
    const issuer = { name: "Fictional Supplies Ltd", vatNumber: "099999999" };
    expect(
      purchaseSupplierOf(row(TRANSMITTED, payload("1.1", { issuer }))),
    ).toBeNull();
    expect(
      purchaseSupplierOf(row(RECEIVED, payload("14.2", { issuer }))),
    ).toBeNull();
  });
});
