import { test, expect, type Page } from "@playwright/test";
import { registerTestUser, loginTestUser } from "./helpers";

// Happy path: open the month checklist, build a package and download it.
// Needs the worker running, because the ZIP is built by a background job.
test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Accountant package", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("builds a month package and downloads the ZIP", async () => {
    const period = new Date().toISOString().slice(0, 7);
    await page.goto(`/accountant?period=${period}`);

    await expect(page.getByTestId("accountant-build")).toBeEnabled();
    await page.getByTestId("accountant-build").click();

    const ready = page
      .getByTestId("accountant-builds")
      .locator('tr[data-status="ready"]')
      .first();
    await expect(ready).toBeVisible({ timeout: 30_000 });

    const href = await ready.locator("a").first().getAttribute("href");
    expect(href).toMatch(
      /^\/api\/accountant\/packages\/[0-9a-f-]{36}\/download$/,
    );

    const response = await page.request.get(href!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("application/zip");
  });

  test("answers 404 for an unknown package id", async () => {
    const response = await page.request.get(
      "/api/accountant/packages/00000000-0000-4000-8000-000000000000/download",
    );
    expect(response.status()).toBe(404);
  });
});
