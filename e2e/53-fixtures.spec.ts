// The fixtures themselves: every test gets its own account and organisation,
// pages are hydrated after gotoReady, and a second account sees nothing of the
// first. Safe to repeat (`--repeat-each`), because nothing is shared.
import { test, expect } from "./fixtures";
import { createContact } from "./helpers";

const COMPANY = "Isolation Check Ltd";
const emails = new Set<string>();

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
    await expect(page.getByText(COMPANY)).toHaveCount(0);

    await createContact(page, { company: COMPANY });
    await expect(page.getByText(COMPANY).first()).toBeVisible();
  });

  test("the next test has a new organisation with no contacts", async ({
    page,
    account,
    gotoReady,
  }) => {
    expect(emails.has(account.email)).toBe(false);
    emails.add(account.email);

    await gotoReady("/contacts");
    await expect(page.getByText(COMPANY)).toHaveCount(0);
  });

  test("a second account sees nothing of the first", async ({
    page,
    account,
    makeAccount,
  }) => {
    await page.goto("/contacts");
    await createContact(page, { company: COMPANY });
    await expect(page.getByText(COMPANY).first()).toBeVisible();

    const other = await makeAccount();
    expect(other.account.email).not.toBe(account.email);
    await other.page.goto("/contacts");
    await expect(other.page).toHaveURL(/\/contacts/);
    await expect(other.page.getByText(COMPANY)).toHaveCount(0);
  });
});
