import { describe, it, expect } from "vitest";
import el from "@/messages/el.json";
import es from "@/messages/es.json";
import en from "@/messages/en.json";
import { validateRows } from "@/lib/import/core/validator";
import { expensesImporter } from "@/lib/import/importers/expenses";
import { netFromTotal } from "@/lib/import/core/row-fields";
import type { AmountMessages } from "@/lib/import/core/amount";

// Builds the texts the way commitImport does, from a locale's message file.
function textsFor(messages: Record<string, string>): AmountMessages {
  const t = (key: string, values: Record<string, unknown> = {}) =>
    messages[key].replace(/\{(\w+)\}/g, (_m, name) => String(values[name]));
  return {
    missing: (field) => t("errorAmountMissing", { field }),
    unreadable: (field, value, decimals) =>
      t("errorAmountUnreadable", { field, value, decimals }),
    ambiguous: (field, value) => t("errorAmountAmbiguous", { field, value }),
    tooHigh: (field, value, max) =>
      t("errorAmountTooHigh", { field, value, max }),
    lineTotalTooHigh: (value, max) =>
      t("errorLineTotalTooHigh", { value, max }),
    nameTooLong: (max) => t("errorNameTooLong", { max }),
    invalidDate: () => t("errorInvalidDate"),
    textTooLong: (max) => t("errorTextTooLong", { max }),
    taxExceedsTotal: () => t("errorTaxExceedsTotal"),
  };
}

const enTexts = textsFor(en.import as unknown as Record<string, string>);

function run(row: Record<string, string>, texts = enTexts) {
  const mapping = Object.fromEntries(Object.keys(row).map((k) => [k, k]));
  return validateRows(
    [row],
    mapping,
    expensesImporter as never,
    "org-1",
    "us",
    texts,
  )[0];
}

function savedNet(row: Record<string, string>): string | undefined {
  const r = run({ expenseDate: "2026-04-26", ...row });
  if (r.kind !== "ok") throw new Error(`blocked: ${JSON.stringify(r)}`);
  return (r.data as { subtotal?: string }).subtotal;
}

describe("expenses: net from total and tax", () => {
  it("total 124 and tax 24 with no net column gives net 100", () => {
    expect(savedNet({ total: "124", taxAmount: "24" })).toBe("100.00");
  });

  it("keeps the cents exact where floats would drift", () => {
    expect(savedNet({ total: "0.30", taxAmount: "0.10" })).toBe("0.20");
    expect(savedNet({ total: "124.5", taxAmount: "24.3" })).toBe("100.20");
  });

  it("tax equal to the total gives net 0.00", () => {
    expect(savedNet({ total: "24", taxAmount: "24" })).toBe("0.00");
  });

  it("a net column is kept as given", () => {
    expect(savedNet({ total: "124", taxAmount: "24", subtotal: "99.00" })).toBe(
      "99.00",
    );
  });

  it("no tax column leaves the net to the total", () => {
    expect(savedNet({ total: "124" })).toBeUndefined();
  });

  it("the largest total with a tax gives a net that fits", () => {
    expect(savedNet({ total: "9999999999.99", taxAmount: "0.99" })).toBe(
      "9999999999.00",
    );
  });

  it("a total over the limit is still refused", () => {
    const r = run({
      expenseDate: "2026-04-26",
      total: "10000000000",
      taxAmount: "24",
    });
    expect(r.kind).toBe("blocked");
  });

  it("netFromTotal refuses tax over total and non-amounts", () => {
    expect(netFromTotal("10.00", "10.01")).toBeNull();
    expect(netFromTotal("abc", "1")).toBeNull();
    expect(netFromTotal("10.00", "")).toBeNull();
  });
});

describe.each([
  ["en", en.import],
  ["el", el.import],
  ["es", es.import],
] as const)("%s: tax more than total", (_locale, messages) => {
  const texts = textsFor(messages as unknown as Record<string, string>);

  it("fails the row with a translated message", () => {
    const r = run(
      { expenseDate: "2026-04-26", total: "24", taxAmount: "124" },
      texts,
    );
    expect(r.kind).toBe("blocked");
    const out = r.kind === "blocked" ? r.messages : [];
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("taxAmount");
    expect(out[0]).toContain(
      (messages as unknown as Record<string, string>).errorTaxExceedsTotal,
    );
  });

  it("is fine when a net column is given", () => {
    const r = run(
      {
        expenseDate: "2026-04-26",
        total: "24",
        taxAmount: "124",
        subtotal: "5",
      },
      texts,
    );
    expect(r.kind).toBe("ok");
  });
});
