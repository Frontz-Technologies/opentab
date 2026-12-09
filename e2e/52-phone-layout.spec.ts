import { test, expect, type Page } from "@playwright/test";
import {
  registerTestUser,
  loginTestUser,
  createContact,
  pickClient,
  fillLineItem,
} from "./helpers";

test.describe.configure({ mode: "serial" });

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:3000";
const CLIENT = "Phone Layout Client";
const LONG_ITEM =
  "A very long line item name that must wrap or shrink and never push the page sideways";

async function setLocale(page: Page, locale: string) {
  await page
    .context()
    .addCookies([{ name: "locale", value: locale, url: BASE_URL }]);
}

async function expectNoSidewaysScroll(page: Page, label: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  // Allow 1px sub-pixel rounding drift.
  expect(
    scrollWidth,
    `${label}: scrollWidth ${scrollWidth} > clientWidth ${clientWidth}`,
  ).toBeLessThanOrEqual(clientWidth + 1);
}

test.describe("Phone and tablet layout", () => {
  let page: Page;
  let invoiceUrl: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
    await setLocale(page, "en");
    await createContact(page, { company: CLIENT });
    await page.goto("/invoices/new");
    await pickClient(page, CLIENT);
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: LONG_ITEM, qty: "1", price: "100" });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await page.waitForURL("**/invoices", { timeout: 15000 });
    await page.getByText(CLIENT).first().click();
    await page.waitForURL("**/invoices/**");
    invoiceUrl = page.url();
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("no sideways scroll at 375 px", async () => {
    await setLocale(page, "en");
    await page.setViewportSize({ width: 375, height: 812 });

    await page.goto("/invoices/new");
    await pickClient(page, CLIENT);
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: LONG_ITEM, qty: "1", price: "100" });
    await expectNoSidewaysScroll(page, "/invoices/new");

    for (const path of [
      invoiceUrl,
      "/expenses/categories",
      "/reports/vat",
      "/expenses/new",
    ]) {
      await page.goto(path);
      await expect(page.locator("main").first()).toBeVisible();
      await expectNoSidewaysScroll(page, path);
    }
  });

  for (const locale of ["en", "el", "es"]) {
    test(`no sideways scroll on Reports > P&L at 375 px in ${locale}`, async () => {
      await setLocale(page, locale);
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto("/reports/pnl");
      await expect(page.locator("main").first()).toBeVisible();
      await expectNoSidewaysScroll(page, `/reports/pnl ${locale}`);
    });
  }

  for (const locale of ["el", "es"]) {
    test(`no sideways scroll on /expenses/new at 375 px in ${locale}`, async () => {
      await setLocale(page, locale);
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto("/expenses/new");
      await expect(page.locator("main").first()).toBeVisible();
      await expectNoSidewaysScroll(page, `/expenses/new ${locale}`);
    });
  }

  test("no sideways scroll on the documents page at 768 px", async () => {
    await setLocale(page, "en");
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/documents");
    await expect(page.locator("main").first()).toBeVisible();
    await expectNoSidewaysScroll(page, "/documents");
  });

  test("Greek buttons and menu labels fit at 320 px", async () => {
    await setLocale(page, "el");
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/settings/integrations/mydata");
    await expect(page.locator("main").first()).toBeVisible();
    await expectNoSidewaysScroll(page, "mydata settings");

    // Every button sits inside the screen, and none cuts its own text.
    const cut = await page.locator("main button:visible").evaluateAll((els) =>
      els.flatMap((el) => {
        const box = el.getBoundingClientRect();
        const problems: string[] = [];
        if (box.right > document.documentElement.clientWidth)
          problems.push("outside screen");
        if (el.scrollWidth > el.clientWidth) problems.push("text cut");
        return problems.length ? [`${el.textContent}: ${problems}`] : [];
      }),
    );
    expect(cut, cut.join("; ")).toEqual([]);

    // All five bottom-menu labels (More included) fit their cell.
    const labels = page.locator("nav .font-label:visible");
    await expect(labels).toHaveCount(5);
    const sizes = await labels.evaluateAll((els) =>
      els.map((el) => ({
        text: el.textContent,
        font: getComputedStyle(el).fontSize,
        cut: el.scrollWidth > el.clientWidth,
      })),
    );
    expect(
      sizes.filter((s) => s.cut).map((s) => s.text),
      "menu labels that overflow their cell",
    ).toEqual([]);
    expect(
      new Set(sizes.map((s) => s.font)).size,
      `label sizes: ${sizes.map((s) => s.font)}`,
    ).toBe(1);
  });
});
