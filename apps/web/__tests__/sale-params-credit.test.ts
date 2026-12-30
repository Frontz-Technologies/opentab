import { describe, expect, it } from "vitest";

import {
  saleChip,
  saleHref,
  saleSearchInput,
} from "@/app/(app)/invoices/sale-params";

describe("credit note list params", () => {
  it("sends the void status as status, never as view", () => {
    expect(
      saleSearchInput(
        { status: "void", q: "CN-1" },
        "2026-12-10",
        "credit_note",
      ),
    ).toStrictEqual({
      status: "void",
      query: "CN-1",
      today: "2026-12-10",
      limit: 25,
      offset: 0,
    });
  });

  it.each(["draft", "issued"])(
    "sends %s as status and no view key",
    (status) => {
      expect(
        saleSearchInput({ status }, "2026-12-10", "credit_note"),
      ).toStrictEqual({
        status,
        today: "2026-12-10",
        limit: 25,
        offset: 0,
      });
    },
  );

  it.each([{ status: "paid" }, { status: "open" }, { filter: "overdue" }])(
    "%j has neither view nor status for a credit note",
    (params) => {
      const input = saleSearchInput(params, "2026-12-10", "credit_note");
      expect(input).not.toHaveProperty("view");
      expect(input).not.toHaveProperty("status");
    },
  );

  it("builds the credit note href on its own path", () => {
    expect(saleHref("issued", "a b", "credit_note")).toBe(
      "/credit-notes?status=issued&q=a%20b",
    );
    expect(saleHref("all", "", "credit_note")).toBe("/credit-notes");
  });
});

describe("quote list params", () => {
  it("keeps each of the quote statuses as a chip", () => {
    for (const status of [
      "draft",
      "sent",
      "accepted",
      "rejected",
      "converted",
    ]) {
      expect(saleChip({ status }, "quote")).toBe(status);
    }
  });

  it("maps anything else to the all chip", () => {
    expect(saleChip({}, "quote")).toBe("all");
    expect(saleChip({ status: "void" }, "quote")).toBe("all");
    expect(saleChip({ filter: "overdue" }, "quote")).toBe("all");
  });

  it("sends the status as status, never as view", () => {
    expect(
      saleSearchInput({ status: "accepted", q: "Q-1" }, "2026-12-10", "quote"),
    ).toStrictEqual({
      status: "accepted",
      query: "Q-1",
      today: "2026-12-10",
      limit: 25,
      offset: 0,
    });
    const input = saleSearchInput({}, "2026-12-10", "quote");
    expect(input).not.toHaveProperty("view");
    expect(input).not.toHaveProperty("status");
  });

  it("builds the quote href on its own path", () => {
    expect(saleHref("sent", "a b", "quote")).toBe(
      "/quotes?status=sent&q=a%20b",
    );
    expect(saleHref("all", "", "quote")).toBe("/quotes");
  });
});
