// The fixtures themselves: every test gets its own account and organisation,
// pages are hydrated after gotoReady, and a second account sees nothing of the
// first. Safe to repeat (`--repeat-each`), because nothing is shared.
import { test, expect, goReady } from "./fixtures";
import type { Page } from "@playwright/test";

const COMPANY = "Isolation Check Ltd";
const emails = new Set<string>();

// Not createContact from helpers: it clicks without waiting for hydration.
async function addContact(
  page: Page,
  gotoReady: (path: string) => Promise<void>,
) {
  await gotoReady("/contacts/new");
  await page.locator('input[name="company"]').fill(COMPANY);
  await page.getByRole("button", { name: "Add Contact", exact: true }).click();
  await page.waitForURL("**/contacts");
  await expect(page.getByText(COMPANY).first()).toBeVisible();
}

test.describe("test fixtures", () => {
  test("a test starts signed in on a hydrated page", async ({
    page,
    account,
    gotoReady,
  }) => {
    expect(emails.has(account.email)).toBe(false);
    emails.add(account.email);

    await gotoReady("/dashboard");
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  });

  test("data made in one test is not there in the next", async ({
    page,
    account,
    gotoReady,
  }) => {
    expect(emails.has(account.email)).toBe(false);
    emails.add(account.email);

    await gotoReady("/contacts");
    await expect(page).toHaveURL(/\/contacts/);
    await expect(page.getByText(COMPANY)).toHaveCount(0);

    await addContact(page, gotoReady);
  });

  test("the next test has a new organisation with no contacts", async ({
    page,
    account,
    gotoReady,
  }) => {
    expect(emails.has(account.email)).toBe(false);
    emails.add(account.email);

    await gotoReady("/contacts");
    await expect(page).toHaveURL(/\/contacts/);
    await expect(page.getByText(COMPANY)).toHaveCount(0);
  });

  test("a second account sees nothing of the first", async ({
    page,
    account,
    gotoReady,
    makeAccount,
  }) => {
    await addContact(page, gotoReady);

    const other = await makeAccount();
    expect(other.account.email).not.toBe(account.email);
    await goReady(other.page, "/contacts");
    await expect(other.page).toHaveURL(/\/contacts/);
    await expect(other.page.getByText(COMPANY)).toHaveCount(0);
  });
});
