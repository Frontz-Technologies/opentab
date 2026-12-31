import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import {
  createContact,
  pickSupplier,
  pickFirstCategory,
  fillLineItem,
  chooseSelectOption,
} from "./helpers";
import { draftSale, publishDraft } from "./sale-form";

test.describe.configure({ mode: "serial" });

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:3000";
const WIDTHS = [1920, 1440, 1280, 768, 375];
const THEMES = ["dark", "light"] as const;
// Number format follows the language of the run: English us, Greek eu,
// Spanish fr (space as the thousands separator, the widest of the three).
const RUNS = [
  { locale: "en", format: /\(US\)/, label: "us" },
  { locale: "el", format: /\(European\)/, label: "eu" },
  { locale: "es", format: /\(French/, label: "fr" },
] as const;

const FORMAT_TRIGGER = /\(US\)|\(European\)|\(French/;

async function setNumberFormat(page: Page, format: string | RegExp) {
  await setLocale(page, "en");
  await goReady(page, "/settings/general");
  await chooseSelectOption(
    page,
    page.getByRole("combobox").filter({ hasText: FORMAT_TRIGGER }),
    format,
  );
  await page.getByRole("button", { name: /^Save changes$/i }).click();
  // The toast shows once the preference is stored.
  await expect(page.getByText("Preferences saved")).toBeVisible();
}

async function setLocale(page: Page, locale: string) {
  await page
    .context()
    .addCookies([{ name: "locale", value: locale, url: BASE_URL }]);
}

test.describe("Dashboard summary cards never cut an amount", () => {
  let page: Page;
  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
    await setLocale(page, "en");
    await createContact(page, { company: "Cards Fit Client" });
    await createContact(page, {
      company: "Cards Fit Supplier",
      type: "supplier",
    });

    // Eight-digit revenue. Whole numbers: the form reads "." as a thousands
    // separator in the default number format. The line carries 24% VAT, which
    // keeps every figure eight digits: a fresh account has no country, so the
    // line defaults to 0%, and a 0% line cannot be published without a reason.
    await draftSale(page, {
      client: "Cards Fit Client",
      name: "Large project",
      price: "12345678",
      vat: "24",
    });
    // draftSale leaves the app on the saved invoice; publish it there.
    await publishDraft(page);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /Send Invoice/i }).click();
    await expect(page.getByText("The invoice is marked as sent.")).toBeVisible({
      timeout: 10000,
    });
    // "Mark as paid" is gone: the payment is recorded in a dialog.
    await page
      .getByRole("button", { name: "Record payment", exact: true })
      .click();
    const payDialog = page.getByRole("dialog");
    await payDialog
      .getByRole("button", { name: "Record payment", exact: true })
      .click();
    await expect(page.getByText("Payment recorded")).toBeVisible({
      timeout: 10000,
    });

    // Expenses above revenue, so the net profit is negative.
    await goReady(page, "/expenses/new");
    await pickSupplier(page, "Cards Fit Supplier");
    await pickFirstCategory(page);
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Large purchase",
      qty: "1",
      price: "20000000",
    });
    await page.getByTestId("expense-save").click();
    await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/, { timeout: 15000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  for (const run of RUNS) {
    test(`no amount is cut off: ${run.locale}, ${run.label} separators`, async () => {
      // Pick the separators in English, then switch the language.
      await setNumberFormat(page, run.format);
      await setLocale(page, run.locale);

      for (const theme of THEMES) {
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await goReady(page, "/dashboard?period=year");
          await page.evaluate(
            (t) => document.documentElement.classList.toggle("dark", t),
            theme === "dark",
          );
          const values = page.getByTestId("kpi-value");
          // Four summary cards and, above them, the revenue and unpaid
          // widgets plus the tax and VAT widgets that show a figure.
          await expect
            .poll(() => values.count(), { timeout: 15000 })
            .toBeGreaterThanOrEqual(6);

          const cut = await values.evaluateAll((els) =>
            els.flatMap((el) => {
              const card = el.closest(".rounded-2xl")!.getBoundingClientRect();
              const text = el.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(el);
              const glyphs = range.getBoundingClientRect();
              const problems: string[] = [];
              if (el.scrollWidth > el.clientWidth) problems.push("overflows");
              if (glyphs.right > card.right) problems.push("outside card");
              return problems.length
                ? [`${el.textContent} (${text.width}px): ${problems}`]
                : [];
            }),
          );
          expect(
            cut,
            `${run.locale} ${theme} ${width}px: ${cut.join("; ")}`,
          ).toEqual([]);

          // Net profit is the last value on the page and is negative.
          await expect(values.last()).toContainText("-");
        }
      }
    });
  }
});
