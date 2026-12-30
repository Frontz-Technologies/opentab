import { beforeEach, describe, expect, it, vi } from "vitest";

const { runAction } = vi.hoisted(() => ({ runAction: vi.fn() }));
vi.mock("@/lib/capabilities", () => ({ runAction }));

import {
  saleChip,
  saleSearchInput,
  saleHref,
} from "@/app/(app)/invoices/sale-params";
import { loadSale, loadSaleList } from "@/app/(app)/invoices/sale-load";

const ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => runAction.mockReset());

describe("sale list params", () => {
  it.each([
    [{}, "all"],
    [{ filter: "overdue" }, "overdue"],
    [{ status: "draft" }, "draft"],
    [{ status: "paid" }, "paid"],
    [{ status: "open" }, "open"],
    [{ status: "sent" }, "open"],
    [{ status: "bogus" }, "all"],
    [{ status: ["draft", "paid"] }, "all"],
  ])("%j is the chip %s", (params, chip) => {
    expect(saleChip(params)).toBe(chip);
  });

  it("asks the whole list for the chip, the text and the page", () => {
    expect(
      saleSearchInput({ status: "open", q: "acme", page: "3" }, "2026-12-10"),
    ).toStrictEqual({
      view: "open",
      query: "acme",
      today: "2026-12-10",
      limit: 25,
      offset: 50,
    });
    expect(saleSearchInput({}, "2026-12-10")).toStrictEqual({
      today: "2026-12-10",
      limit: 25,
      offset: 0,
    });
  });

  it("cuts the text at the length the search accepts", () => {
    expect(
      saleSearchInput({ q: "x".repeat(300) }, "2026-12-10").query,
    ).toHaveLength(100);
  });

  it("builds the href of a chip and keeps the text", () => {
    expect(saleHref("all", "")).toBe("/invoices");
    expect(saleHref("overdue", "")).toBe("/invoices?filter=overdue");
    expect(saleHref("open", "a b")).toBe("/invoices?status=open&q=a%20b");
  });
});

describe("loaders", () => {
  it("reads the list through the search capability", async () => {
    runAction.mockResolvedValue({ ok: true, data: { items: [], total: 0 } });
    await loadSaleList({ status: "paid" }, "2026-12-10");
    expect(runAction).toHaveBeenCalledWith("search_invoices", {
      view: "paid",
      today: "2026-12-10",
      limit: 25,
      offset: 0,
    });
  });

  it("reads a credit note list through the credit note search capability", async () => {
    runAction.mockResolvedValue({ ok: true, data: { items: [], total: 0 } });
    await loadSaleList({}, "2026-12-10", "credit_note");
    expect(runAction).toHaveBeenCalledWith("search_credit_notes", {
      today: "2026-12-10",
      limit: 25,
      offset: 0,
    });
  });

  it("throws when the list cannot be read", async () => {
    runAction.mockResolvedValue({ ok: false, error: { code: "internal" } });
    await expect(loadSaleList({}, "2026-12-10")).rejects.toThrow();
  });

  it("reads one invoice through the get capability", async () => {
    runAction.mockResolvedValue({ ok: true, data: { id: ID } });
    expect(await loadSale(ID)).toStrictEqual({ id: ID });
    expect(runAction).toHaveBeenCalledWith("get_invoice", { id: ID });
  });

  it("reads one credit note through its get capability", async () => {
    runAction.mockResolvedValue({ ok: true, data: { id: ID } });
    expect(await loadSale(ID, "credit_note")).toStrictEqual({ id: ID });
    expect(runAction).toHaveBeenCalledWith("get_credit_note", { id: ID });
  });

  it.each(["not_found", "invalid_input", "forbidden"])(
    "gives nothing, never data, when the capability says %s",
    async (code) => {
      runAction.mockResolvedValue({ ok: false, error: { code } });
      expect(await loadSale(ID)).toBeNull();
    },
  );
});
