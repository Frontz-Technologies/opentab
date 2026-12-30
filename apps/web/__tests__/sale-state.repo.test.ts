import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SALE_COLORS, STATE_KEYS } from "@/app/(app)/invoices/sale-state";

describe("the words and colours of a sale state", () => {
  it("lives in a plain file: the server page reads it too, and a client file hands a server only a reference", () => {
    const source = readFileSync(
      new URL("../app/(app)/invoices/sale-state.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/["']use client["']/);
  });

  it("has one colour and one text key for each state and for overdue", () => {
    const states = [
      "draft",
      "published",
      "sent",
      "paid",
      "cancelled",
      "accepted",
      "rejected",
      "converted",
      "overdue",
    ];
    expect(Object.keys(SALE_COLORS).sort()).toStrictEqual([...states].sort());
    expect(Object.keys(STATE_KEYS).sort()).toStrictEqual([...states].sort());
  });
});
