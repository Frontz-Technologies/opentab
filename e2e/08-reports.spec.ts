import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import type { Account } from "./fixtures";
import { setTestOrgCountry } from "./seed";

test.describe.configure({ mode: "serial" });

test.describe("Reports", () => {
  let page: Page;
  let account: Account;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    account = await signUp(page);
    await goReady(page, "/dashboard");
    // Expand the sidebar so nav-link labels enter the accessible-name
    // tree; the first test clicks the Reports link via `getByRole`.
    // Same pattern used in 04-navigation.spec.ts.
    await page
      .context()
      .addCookies([{ name: "sidebar_state", value: "true", url: page.url() }]);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("reports page is accessible via sidebar", async () => {
    await goReady(page, "/dashboard");
    const sidebar = page.locator('[data-slot="sidebar"]');
    await expect(sidebar.getByRole("link", { name: /Reports/ })).toBeVisible();
    await sidebar.getByRole("link", { name: /Reports/ }).click();
    await page.waitForURL("**/reports");
  });

  test("reports landing redirects to the P&L report", async () => {
    // /reports has no index page any more: it redirects to /reports/pnl and
    // the report tab strip links between the reports.
    await goReady(page, "/reports");
    await page.waitForURL("**/reports/pnl");
    await expect(
      page.getByRole("heading", { name: "Profit & Loss", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Profit & Loss", exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/reports-index.png" });
  });

  test("P&L report page loads", async () => {
    await goReady(page, "/reports/pnl");
    // PnlClient renders a DateRangePicker (button trigger) and presets.
    await expect(
      page.getByRole("button", { name: /date range/i }).first(),
    ).toBeVisible({
      timeout: 10000,
    });
    await page.screenshot({ path: "e2e/screenshots/reports-pnl.png" });
  });

  test("P&L report has period preset buttons", async () => {
    // The PnlClient renders month/quarter/year preset buttons
    await expect(
      page.locator("button").filter({ hasText: /Month/i }),
    ).toBeVisible();
    await expect(
      page.locator("button").filter({ hasText: /Quarter/i }),
    ).toBeVisible();
    await expect(
      page.locator("button").filter({ hasText: /This Year/i }),
    ).toBeVisible();
  });

  test("a Greek company sees its VAT report", async () => {
    await goReady(page, "/reports/vat");
    await expect(
      page.getByRole("heading", { name: "VAT", exact: true, level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /date range/i }).first(),
    ).toBeVisible();
    // Nothing is booked: the tables are there and the net figure is zero.
    await expect(
      page.getByRole("heading", { name: "Output VAT (Sales)" }),
    ).toBeVisible();
    await expect(page.getByText("VAT Refund Due").locator("..")).toContainText(
      /0[.,]00/,
    );
    await page.screenshot({ path: "e2e/screenshots/reports-vat.png" });
  });

  test("a Greek company sees the tax projection page", async () => {
    await goReady(page, "/reports/tax-projection");
    await expect(
      page.getByRole("heading", { name: "Tax Projection", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Coming soon" }),
    ).toBeVisible();
    await page.screenshot({
      path: "e2e/screenshots/reports-tax-projection.png",
    });
  });

  test("a company without a country package is sent to the P&L report", async () => {
    await setTestOrgCountry(account.email, "DK");
    for (const report of ["vat", "tax-projection"]) {
      await goReady(page, `/reports/${report}`);
      await expect(page).toHaveURL(/\/reports\/pnl$/);
    }
    await setTestOrgCountry(account.email, "GR");
  });

  test("Reports tab strip does not wrap labels on a 360px viewport", async () => {
    await page.setViewportSize({ width: 360, height: 800 });
    await goReady(page, "/reports/pnl");

    const tabs = page.locator("a, button").filter({
      hasText:
        /^(Profit|VAT|Tax|Έσοδα|ΦΠΑ|Φορολογική|Ganancias|IVA|Proyección)/,
    });
    const heights = await tabs.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().height),
    );
    for (const h of heights) {
      // h-8 (32px) + py-1.5 padding = ~40px max single-line; wrapped ~52+.
      expect(h).toBeLessThan(44);
    }

    // Reset for any subsequent tests in this file.
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test('active Reports tab carries aria-current="page"', async () => {
    await page.setViewportSize({ width: 1200, height: 800 });
    await goReady(page, "/reports/pnl");
    // The active link in the Reports tab strip is the one with
    // aria-current="page". AnimatedFilterBar in link mode sets this on
    // the active item only, so exactly one match should exist.
    const activeTab = page.locator('a[aria-current="page"]').first();
    await expect(activeTab).toBeVisible();
    // The accessible name should be the P&L label in the active locale.
    const text = (await activeTab.textContent())?.trim();
    expect(text).toMatch(/Profit & Loss|Έσοδα & Έξοδα|Ganancias y pérdidas/);

    // Reset for any subsequent tests in this file.
    await page.setViewportSize({ width: 1280, height: 720 });
  });
});
