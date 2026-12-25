import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { saleErrorKey } from "@/lib/invoicing/sale-error-key";
import { NOTICE_KEYS } from "@/app/(app)/invoices/[id]/sale-detail-view";

const locales = { en, el, es } as const;
const source = readFileSync(
  new URL("../lib/invoicing/sale-error-key.ts", import.meta.url),
  "utf8",
);
const usedKeys = new Set([
  ...[...source.matchAll(/\["[a-z_]+", "([A-Za-z]+)"\]/g)].map((m) => m[1]),
  "demo",
  "noPermission",
  "voidPaymentFirst",
  "notFound",
  "changedElsewhere",
  "generic",
]);

describe.each(Object.entries(locales))("%s texts", (_name, m) => {
  it("has a text for every error key, and no key nobody uses", () => {
    expect(Object.keys(m.saleErrors).sort()).toStrictEqual(
      [...usedKeys].sort(),
    );
    for (const v of Object.values(m.saleErrors)) expect(v.trim()).not.toBe("");
  });

  it("has a text for every notice the detail page shows", () => {
    for (const key of Object.values(NOTICE_KEYS)) {
      expect(m.invoices).toHaveProperty(key);
    }
  });

  it("keeps the amount placeholder where the error carries an amount", () => {
    expect(m.saleErrors.exceedsOpen).toContain("{amount}");
    expect(m.saleErrors.overCredit).toContain("{amount}");
  });
});

it("maps a reason to a key that has a text", () => {
  const { key } = saleErrorKey({
    code: "invalid_state",
    issues: [{ path: "reason", message: "exceeds_open_balance" }],
  });
  expect(en.saleErrors).toHaveProperty(key);
});
