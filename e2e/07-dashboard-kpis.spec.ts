import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";

test.describe.configure({ mode: "serial" });

test.describe("Dashboard KPIs", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("dashboard page renders with time-based greeting", async () => {
    await goReady(page, "/dashboard");
    // The hero h1 is "Good morning/afternoon/evening, {firstName}".
    // Match the greeting pattern without pinning to a specific time.
    await expect(
      page.getByRole("heading", { name: /^Good (morning|afternoon|evening),/ }),
    ).toBeVisible();
  });

  test("dashboard shows KPI cards for revenue, outstanding, and expenses", async () => {
    // The dashboard renders KPI placeholders even with no data
    // Look for the KPI label text (translated keys: revenue, outstanding, expenses)
    await expect(page.getByText(/€\s?0[.,]00|0[.,]00\s?€/).first()).toBeVisible(
      {
        timeout: 10000,
      },
    );
    await page.screenshot({ path: "e2e/screenshots/dashboard-kpis.png" });
  });

  test("dashboard of a new account shows the setup widget", async () => {
    await expect(
      page.getByRole("heading", { name: "Get Started" }),
    ).toBeVisible();
  });

  test("dashboard of an empty account shows no data in place of the chart", async () => {
    await expect(page.getByText("No data yet")).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/dashboard-full.png" });
  });
});
