import type { Page } from "@playwright/test";
import { test, expect, goReady, reloadHydrated } from "./fixtures";

// window.isSecureContext is forced, so the spec does not depend on the e2e server's origin.
async function forceSecureContext(page: Page, secure: boolean) {
  await page.addInitScript((value) => {
    Object.defineProperty(window, "isSecureContext", { value });
  }, secure);
}

test.describe("Insecure connection banner", () => {
  test("shows on plain HTTP and stays dismissed for the session", async ({
    page,
  }) => {
    await forceSecureContext(page, false);
    await goReady(page, "/login");

    const banner = page.getByTestId("insecure-connection-banner");
    await expect(banner).toContainText("This connection is not encrypted.");

    await page.getByRole("button", { name: "Dismiss warning" }).click();
    await expect(banner).toBeHidden();

    await reloadHydrated(page);
    await page.waitForLoadState("networkidle");
    await expect(banner).toBeHidden();
  });

  test("is not shown in a secure context", async ({ page }) => {
    await forceSecureContext(page, true);
    await goReady(page, "/login");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("insecure-connection-banner")).toBeHidden();
  });
});
