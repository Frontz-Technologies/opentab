import type { Page } from "@playwright/test";
import { test, expect, goReady } from "./fixtures";

// minRows says the page is populated; lists paginate at about 25, so it stays below one page.
// Exact seed counts: __tests__/demo-populate.test.ts.
const POPULATED_PAGES: { path: string; heading: string; minRows: number }[] = [
  { path: "/contacts", heading: "Contacts", minRows: 12 },
  { path: "/products", heading: "Products", minRows: 6 },
  { path: "/invoices", heading: "Invoices", minRows: 20 },
  { path: "/expenses", heading: "Expenses", minRows: 20 },
];

async function assertNoHorizontalOverflow(
  page: Page,
  label: string,
): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  // Allow 1px sub-pixel rounding drift.
  expect(
    scrollWidth,
    `${label}: horizontal overflow (scrollWidth ${scrollWidth} > clientWidth ${clientWidth})`,
  ).toBeLessThanOrEqual(clientWidth + 1);
}

test.describe("Demo mode happy path", () => {
  // Cold compile costs 5-20 s per page on a slow dev VM, demo provisioning about 7 s more.
  test.setTimeout(240_000);

  test("Try-Demo signs in and every list page is populated without overflow", async ({
    page,
  }) => {
    await goReady(page, "/login");

    // Demo card is gated on DEMO_SAMPLE_DATA_ENABLED — injected
    // via the webServer command in playwright.config.ts.
    await page.getByTestId("login-demo-card").waitFor();
    await page.getByRole("button", { name: /Try the demo/i }).click();

    // First-call demo populate, sign-in and a cold /dashboard compile add up to 40 s.
    await page.waitForURL("**/dashboard", { timeout: 60_000 });
    await expect(
      page.getByRole("heading", { name: /^Good (morning|afternoon|evening),/ }),
    ).toBeVisible();

    // Dashboard KPI cards must not overflow their grid with realistic totals.
    await assertNoHorizontalOverflow(page, "/dashboard");

    for (const { path, heading, minRows } of POPULATED_PAGES) {
      await goReady(page, path);
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();

      // Populated list: rows can be <tbody tr>, data-testid*="row",
      // or role=listitem depending on the surface.
      const rowCount = await page
        .locator('[data-testid*="row"], tbody tr, [role="listitem"]')
        .count();
      expect(
        rowCount,
        `${path} should show at least ${minRows} populated rows, got ${rowCount}`,
      ).toBeGreaterThanOrEqual(minRows);

      await assertNoHorizontalOverflow(page, path);
    }
  });
});
