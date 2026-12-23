import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady, reloadHydrated } from "./fixtures";

test.describe.configure({ mode: "serial" });

test.describe("Settings", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("settings root redirects to organisation", async () => {
    await goReady(page, "/settings");
    await page.waitForURL("**/settings/organisation");
    expect(page.url()).toContain("/settings/organisation");
  });

  test("old /settings/company redirects to /settings/organisation", async () => {
    await goReady(page, "/settings/company");
    await page.waitForURL("**/settings/organisation");
    expect(page.url()).toContain("/settings/organisation");
  });

  test("organisation settings page renders", async () => {
    await goReady(page, "/settings/organisation");
    await expect(
      page.getByRole("heading", { name: /Organisation Settings/i }),
    ).toBeVisible();
    await expect(
      page.locator('input[name="name"]').or(page.getByLabel(/name/i)).first(),
    ).toBeVisible();
  });

  test("general settings page renders", async () => {
    await goReady(page, "/settings/general");
    await expect(
      page.getByRole("heading", { name: /General/i }).first(),
    ).toBeVisible();
  });

  test("account settings page renders", async () => {
    await goReady(page, "/settings/account");
    await expect(
      page.getByRole("heading", { name: /Account/i }).first(),
    ).toBeVisible();
  });

  test("appearance settings page renders", async () => {
    await goReady(page, "/settings/appearance");
    await expect(
      page.getByRole("heading", { name: /Appearance/i }).first(),
    ).toBeVisible();
    // `getByText("Dark")` was resolving to 4 elements (icon + label
    // across radio options). Target the actual radio control instead.
    await expect(
      page.getByRole("button", { name: /Dark/i }).first(),
    ).toBeVisible();
  });

  test("integrations page renders", async () => {
    await goReady(page, "/settings/integrations");
    await expect(
      page.getByRole("heading", { name: /Integrations/i }).first(),
    ).toBeVisible();
  });

  test("myDATA integration redirects for non-GR orgs", async () => {
    await goReady(page, "/settings/integrations/mydata");
    const url = page.url();
    if (url.includes("/settings/integrations/mydata")) {
      // GR org — myDATA settings page renders
      // A settings page can nest a second <main>: take the first.
      await expect(page.locator("main").first()).toBeVisible();
    } else {
      // Non-GR org — redirects to integrations list
      expect(url).toMatch(/\/settings\/integrations/);
    }
  });

  test("settings nav is visible in sidebar", async () => {
    // The previous test ends on a redirecting page; let it settle so goto is not aborted.
    await page.waitForLoadState("networkidle");
    await goReady(page, "/dashboard");
    await expect(page.locator('a[href^="/settings"]').first()).toBeVisible();
  });

  test("general settings has language selector with 3 options", async () => {
    await goReady(page, "/settings/general");
    // Language is a Radix Select (role=combobox), not a native <select>.
    const localeSelect = page
      .getByRole("combobox")
      .filter({ hasText: /English|Ελληνικά|Español/ })
      .first();
    if (await localeSelect.isVisible()) {
      await localeSelect.click();
      await expect(page.getByRole("option")).toHaveCount(3);
      await page.keyboard.press("Escape");
    }
  });

  test("settings secondary nav highlights active tab", async () => {
    await goReady(page, "/settings/general");
    const generalLink = page.locator('a[href="/settings/general"]').first();
    await expect(generalLink).toBeVisible();
  });

  test("Appearance → Light removes the dark class on <html>", async () => {
    await goReady(page, "/settings/appearance");
    const root = page.locator("html");
    // Dark is the default; ensure starting state
    await expect(root).toHaveClass(/(^| )dark( |$)/);

    await page.getByRole("button", { name: /Light/i }).first().click();
    await page.getByRole("button", { name: /^Save changes$/i }).click();

    // Optimistic client-side flip — class disappears
    await expect(root).not.toHaveClass(/(^| )dark( |$)/, { timeout: 3000 });
  });

  test("Light preference persists across reload", async () => {
    await goReady(page, "/settings/appearance");
    await expect(page.locator("html")).not.toHaveClass(/(^| )dark( |$)/);
    await reloadHydrated(page);
    await expect(page.locator("html")).not.toHaveClass(/(^| )dark( |$)/);
  });

  test("Appearance → Dark re-adds the dark class", async () => {
    await goReady(page, "/settings/appearance");
    await page.getByRole("button", { name: /Dark/i }).first().click();
    await page.getByRole("button", { name: /^Save changes$/i }).click();
    await expect(page.locator("html")).toHaveClass(/(^| )dark( |$)/, {
      timeout: 3000,
    });
  });

  test("settings forms are rendered once at desktop and mobile widths", async () => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });

      await goReady(page, "/settings/organisation");
      await expect(page.locator("main form")).toHaveCount(1);
      await expect(page.locator('form input[name="taxId"]')).toHaveCount(1);
      await expect(page.locator('form input[name="email"]')).toHaveCount(1);

      await goReady(page, "/settings/account");
      await expect(page.locator("main form")).toHaveCount(2);
      await expect(page.locator('form input[name="name"]')).toHaveCount(1);
      await expect(
        page.locator('form input[name="currentPassword"]'),
      ).toHaveCount(1);
    }
  });

  test("account settings - edit name and save", async () => {
    await goReady(page, "/settings/account");
    await page.locator('form input[name="name"]').fill("Renamed Owner");
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .first()
      .click();
    await expect(page.getByText("Profile updated")).toBeVisible({
      timeout: 10000,
    });
    await reloadHydrated(page);
    await expect(page.locator('form input[name="name"]')).toHaveValue(
      "Renamed Owner",
    );
  });

  test("general settings - switch a notification and save", async () => {
    // Flip, save and check after a reload; flip back so the spec can repeat.
    async function flipAndSave() {
      await goReady(page, "/settings/general");
      const box = page.getByRole("checkbox", {
        name: "Email when an invoice is paid",
      });
      const before = await box.isChecked();
      await box.click();
      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
      await expect(page.getByText("Preferences saved")).toBeVisible({
        timeout: 10000,
      });
      await reloadHydrated(page);
      if (before) await expect(box).not.toBeChecked();
      else await expect(box).toBeChecked();
    }
    await flipAndSave();
    await flipAndSave();
  });
});
