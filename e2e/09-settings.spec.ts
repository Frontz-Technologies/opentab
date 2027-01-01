import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady, reloadHydrated } from "./fixtures";
import type { Account } from "./fixtures";
import { setTestOrgCountry } from "./seed";

test.describe.configure({ mode: "serial" });

test.describe("Settings", () => {
  let page: Page;
  let account: Account;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    account = await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("settings root redirects to organisation", async () => {
    await goReady(page, "/settings");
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

  test("the company time zone can be changed", async () => {
    await goReady(page, "/settings/organisation");
    const zone = page.getByRole("button", { name: "Time zone" });
    await zone.click();
    await page.getByPlaceholder("Search time zones…").fill("Lisbon");
    await page.getByRole("option", { name: "Europe/Lisbon" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Changes saved successfully")).toBeVisible();
    await reloadHydrated(page);
    await expect(zone).toContainText("Europe/Lisbon");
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
    await setTestOrgCountry(account.email, "DK");
    await goReady(page, "/settings/integrations/mydata");
    await expect(page).not.toHaveURL(/\/settings\/integrations\/mydata/);
    await expect(page).toHaveURL(/\/settings\/integrations/);
    await setTestOrgCountry(account.email, "GR");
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
    await localeSelect.click();
    await expect(page.getByRole("option")).toHaveCount(3);
    await page.keyboard.press("Escape");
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
    async function flipAndSave(checked: boolean) {
      await goReady(page, "/settings/general");
      const box = page.getByRole("checkbox", {
        name: "Email when an invoice is paid",
      });
      await expect(box).toBeChecked({ checked });
      await box.click();
      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
      await expect(page.getByText("Preferences saved")).toBeVisible({
        timeout: 10000,
      });
      await reloadHydrated(page);
      await expect(box).toBeChecked({ checked: !checked });
    }
    // A new account gets this email.
    await flipAndSave(true);
    await flipAndSave(false);
  });
});
