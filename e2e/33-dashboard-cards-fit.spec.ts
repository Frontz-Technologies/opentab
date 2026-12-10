import { test, expect, type Page } from "@playwright/test";
import {
  registerTestUser,
  loginTestUser,
  createContact,
  pickClient,
  pickSupplier,
  pickFirstCategory,
  fillLineItem,
  chooseSelectOption,
} from "./helpers";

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
  await page.goto("/settings/general");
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
  // The shared e2e user keeps its own number format after this spec.
  let originalFormat: RegExp;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
    await setLocale(page, "en");
    await page.goto("/settings/general");
    const current = await page
      .getByRole("combobox")
      .filter({ hasText: FORMAT_TRIGGER })
      .innerText();
    originalFormat = /\(US\)/.test(current)
      ? /\(US\)/
      : /\(European\)/.test(current)
        ? /\(European\)/
        : /\(French/;
    await createContact(page, { company: "Cards Fit Client" });
    await createContact(page, {
      company: "Cards Fit Supplier",
      type: "supplier",
    });

    // Eight-digit revenue. Whole numbers: the form reads "." as a thousands
    // separator in the default number format.
    await page.goto("/invoices/new");
    await pickClient(page, "Cards Fit Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Large project",
      qty: "1",
      price: "12345678",
    });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await page.waitForURL("**/invoices", { timeout: 15000 });
    await page.getByText("Cards Fit Client").first().click();
    await page.waitForURL("**/invoices/**");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /Publish/i }).click();
    await expect(
      page.getByRole("button", { name: /Send Invoice/i }),
    ).toBeVisible({ timeout: 10000 });
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /Send Invoice/i }).click();
    await expect(
      page.getByRole("button", { name: /Mark as Paid|Paid/i }),
    ).toBeVisible({ timeout: 10000 });

    // Expenses above revenue, so the net profit is negative.
    await page.goto("/expenses/new");
    await pickSupplier(page, "Cards Fit Supplier");
    await pickFirstCategory(page);
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Large purchase",
      qty: "1",
      price: "20000000",
    });
    await page.getByRole("button", { name: /Save/i }).click();
    await page.waitForURL("**/expenses", { timeout: 15000 });
  });

  test.afterAll(async () => {
    await setNumberFormat(page, originalFormat);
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
          await page.goto("/dashboard?period=year");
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
