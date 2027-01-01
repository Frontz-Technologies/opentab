import type { Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { test, expect, goReady, reloadHydrated } from "./fixtures";
import { postAuth } from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Authentication", () => {
  let page: Page;
  // A new user for every run of this group, so a repeat registers again.
  let TEST_USER: { name: string; email: string; password: string };

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    TEST_USER = {
      name: "E2E Auth User",
      email: `e2e-auth-${randomUUID()}@example.test`,
      password: "E2eTestPass123!",
    };
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("login page renders correctly", async () => {
    await goReady(page, "/login");
    await expect(
      page.getByRole("heading", { name: "Welcome back" }),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Password" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Create account" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Forgot password?" }),
    ).toBeVisible();
  });

  test("sign-in button is disabled until both fields have content", async () => {
    await goReady(page, "/login");
    const submit = page.getByRole("button", { name: "Sign in" });
    await expect(submit).toBeDisabled();

    await page.getByRole("textbox", { name: "Email" }).fill("user@example.com");
    await expect(submit).toBeDisabled();

    await page.getByLabel("Password", { exact: true }).fill("hunter2");
    await expect(submit).toBeEnabled();

    await page.getByRole("textbox", { name: "Email" }).fill("");
    await expect(submit).toBeDisabled();

    await page.getByRole("textbox", { name: "Email" }).fill("   ");
    await expect(submit).toBeDisabled();
  });

  test("login error banner has alert role and visible text", async () => {
    await goReady(page, "/login");
    await page
      .getByRole("textbox", { name: "Email" })
      .fill("nobody@example.com");
    await page.getByLabel("Password", { exact: true }).fill("wrongpassword");
    await page.getByRole("button", { name: "Sign in" }).click();

    // Filter by non-empty text to scope past Next.js's own route
    // announcer (<div role="alert" id="__next-route-announcer__">),
    // which also matches getByRole("alert") and trips strict mode.
    const alert = page.getByRole("alert").filter({ hasText: /\S/ });
    await expect(alert).toBeVisible();
  });

  test("register page renders correctly", async () => {
    await goReady(page, "/register");
    await expect(
      page.getByRole("heading", { name: "Create your account" }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Full name" }),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  });

  test("forgot password page renders correctly", async () => {
    await goReady(page, "/forgot-password");
    await expect(
      page.getByRole("heading", { name: "Reset password" }),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Send reset link" }),
    ).toBeVisible();
  });

  test("unauthenticated user is redirected to login", async () => {
    await goReady(page, "/dashboard");
    await page.waitForURL("**/login");
    await expect(
      page.getByRole("heading", { name: "Welcome back" }),
    ).toBeVisible();
  });

  test("register a new user", async () => {
    await goReady(page, "/register");
    await page.getByRole("textbox", { name: "Full name" }).fill(TEST_USER.name);
    await page.getByRole("textbox", { name: "Email" }).fill(TEST_USER.email);
    await page.getByLabel("Password", { exact: true }).fill(TEST_USER.password);
    await page.getByLabel("Confirm password").fill(TEST_USER.password);
    // Greece pre-selects EUR, which enables the submit button.
    await page
      .getByRole("button", { name: "Country of your business" })
      .click();
    await page.getByRole("option", { name: "Greece" }).click();
    // Filled from the browser.
    await expect(
      page.getByRole("button", { name: "Time zone" }),
    ).not.toContainText("Select a time zone");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForURL("**/dashboard", { timeout: 15000 });
    await expect(
      page.getByRole("heading", { name: /^Good (morning|afternoon|evening),/ }),
    ).toBeVisible();
  });

  test("dashboard shows correct org name after registration", async () => {
    // The org name is rendered only in the expanded sidebar header
    // (see `app-sidebar.tsx`'s `!isCollapsed` branch). The sidebar
    // defaults to collapsed (the `sidebar_state` cookie is unset), so
    // we expand it here before asserting — this test is about org-name
    // rendering, not sidebar layout.
    await page
      .context()
      .addCookies([{ name: "sidebar_state", value: "true", url: page.url() }]);
    await reloadHydrated(page);
    // Scope to the sidebar's org-name slot via data-testid and check
    // DOM text content — `truncate` on the span can confuse a plain
    // `getByText(...).toBeVisible()` when the container is narrow.
    await expect(page.getByTestId("sidebar-org-name")).toContainText(
      `${TEST_USER.name}'s Company`,
    );
  });

  test.skip("logout and login again — dropdown trigger needs data-testid", async () => {
    // Click user avatar to open dropdown — it's the rounded-full button
    await page.locator("button.rounded-full").first().click();
    await page.waitForTimeout(500);
    await page.getByText("Log out").click();
    await page.waitForURL("**/login", { timeout: 10000 });

    // Login again
    await page.getByRole("textbox", { name: "Email" }).fill(TEST_USER.email);
    await page
      .getByRole("textbox", { name: "Password" })
      .fill(TEST_USER.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/dashboard");
    await expect(
      page.getByRole("heading", { name: /^Good (morning|afternoon|evening),/ }),
    ).toBeVisible();
  });

  test("wrong password shows error", async () => {
    await goReady(page, "/login");
    await page.getByRole("textbox", { name: "Email" }).fill(TEST_USER.email);
    await page
      .getByRole("textbox", { name: "Password" })
      .fill("WrongPassword!");
    await page.getByRole("button", { name: "Sign in" }).click();
    // Should stay on login page
    await expect(page).toHaveURL(/.*login/);
  });
});

test.describe("Changing the password", () => {
  test("keeps this browser signed in and signs the other one out", async ({
    browser,
  }) => {
    const user = {
      name: "Password Change User",
      email: `pw-change-${Date.now()}@opentab.dev`,
      password: "OldPassword123!",
      country: "GR",
      currency: "EUR",
      timeZone: "Europe/Athens",
    };
    const newPassword = "NewPassword456!";
    const a = await browser.newContext();
    const b = await browser.newContext();
    try {
      const pageA = await a.newPage();
      const pageB = await b.newPage();
      await postAuth(pageA, "/api/auth/sign-up/email", user);
      await postAuth(pageB, "/api/auth/sign-in/email", {
        email: user.email,
        password: user.password,
      });
      await goReady(pageB, "/settings/account");
      await expect(pageB).toHaveURL(/\/settings\/account/);

      await goReady(pageA, "/settings/account");
      await pageA.locator('input[name="currentPassword"]').fill(user.password);
      await pageA.locator('input[name="newPassword"]').fill(newPassword);
      await pageA.locator('input[name="confirmPassword"]').fill(newPassword);
      await pageA.getByRole("button", { name: "Change password" }).click();
      await expect(
        pageA.getByText("Password changed successfully"),
      ).toBeVisible();
      await expect(pageA).toHaveURL(/\/settings\/account/);

      await reloadHydrated(pageA);
      await expect(pageA).toHaveURL(/\/settings\/account/);
      await reloadHydrated(pageB);
      await expect(pageB).toHaveURL(/\/login/);
    } finally {
      await a.close();
      await b.close();
    }
  });
});
