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

  test("does not scroll sideways on a phone in Greek and Spanish", async () => {
    const origin = new URL(page.url()).origin;
    const period = new Date().toISOString().slice(0, 7);
    await page.setViewportSize({ width: 375, height: 812 });
    try {
      for (const locale of ["el", "es"]) {
        await page
          .context()
          .addCookies([{ name: "locale", value: locale, url: origin }]);
        await page.goto(`/accountant?period=${period}`);
        // On a phone the builds show as cards; the ready one from the test
        // above has its Download link inside the screen.
        await expect(page.getByTestId("accountant-builds")).toBeHidden();
        const download = page
          .getByTestId("accountant-builds-cards")
          .locator('li[data-status="ready"]')
          .first()
          .locator("a");
        await expect(download).toBeVisible();
        // Sideways only: the card may sit below the fold, but never off the
        // right edge. Scrolling into view would hide that, so measure first.
        const box = await download.boundingBox();
        expect(box, `locale ${locale}`).not.toBeNull();
        expect(box!.x, `locale ${locale}`).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, `locale ${locale}`).toBeLessThanOrEqual(
          375,
        );
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        expect(overflow, `locale ${locale}`).toBeLessThanOrEqual(0);
      }
    } finally {
      await page.context().clearCookies({ name: "locale" });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test("answers 404 for an unknown package id", async () => {
    const response = await page.request.get(
      "/api/accountant/packages/00000000-0000-4000-8000-000000000000/download",
    );
    expect(response.status()).toBe(404);
  });
});
