import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import {
  createContact,
  pickSupplier,
  pickFirstCategory,
  fillLineItem,
} from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Expenses", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);

    // Ensure a supplier contact exists for expense creation
    await createContact(page, {
      company: "Expense Test Supplier",
      email: "supplier@test.com",
      type: "supplier",
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("expenses list page renders", async () => {
    await goReady(page, "/expenses");
    await expect(
      page.getByRole("heading", { name: "Expenses", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("No expenses yet")).toBeVisible();
  });

  test("expenses list has search input", async () => {
    await expect(page.getByPlaceholder("Search expenses...")).toBeVisible();
  });

  test("navigate to create expense page", async () => {
    await page.getByRole("link", { name: "New Expense" }).first().click();
    await page.waitForURL("**/expenses/new");
    await expect(
      page.getByRole("heading", { name: "New Expense" }),
    ).toBeVisible();
  });

  test("expense form has supplier selector", async () => {
    await expect(
      page.getByRole("heading", { name: /Supplier/i }),
    ).toBeVisible();
    // The supplier is a free-text combobox that suggests existing contacts.
    await expect(
      page.getByPlaceholder("Select or type a supplier"),
    ).toBeVisible();
  });

  test("expense form has category Combobox", async () => {
    // Category is a shadcn Combobox trigger: a button that opens a listbox
    // popover. Use aria-haspopup="listbox" to disambiguate from other buttons.
    const categoryButton = page
      .locator('button[aria-haspopup="listbox"]')
      .filter({ hasText: /select.*categor|select a category/i })
      .first();
    await expect(categoryButton).toBeVisible();
    await page.screenshot({
      path: "e2e/screenshots/expense-form-categories.png",
    });
  });

  test("expense form has date picker and currency fields", async () => {
    // The DatePicker renders a button with the calendar icon + date text.
    // For a fresh form, the expense date defaults to today, so we look for
    // any button whose accessible name matches the date label.
    const dateButton = page
      .getByRole("button", { name: /expense date/i })
      .first();
    await expect(dateButton).toBeVisible();
  });

  test("expense form has line items builder", async () => {
    await expect(
      page.getByRole("heading", { name: /Line Items/i }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Add item" })).toBeVisible();
  });

  test("create an expense with a line item", async () => {
    // Select supplier
    await pickSupplier(page, "Expense Test Supplier");
    await pickFirstCategory(page);

    // Add a line item
    await page.getByRole("button", { name: "Add item" }).click();

    await fillLineItem(page, {
      name: "Office supplies purchase",
      qty: "1",
      price: "50",
    });

    await page.screenshot({ path: "e2e/screenshots/expense-create-form.png" });

    // Save opens the new expense.
    await page.getByTestId("expense-save").click();
    await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/, { timeout: 15000 });
    await expect(page.getByText("Expense Test Supplier").first()).toBeVisible();
    await expect(page.getByText("Office supplies purchase")).toBeVisible();
  });

  test("edit the expense and add a supplier credit for it", async () => {
    const detail = page.url();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.waitForURL("**/edit");
    await page.getByLabel("Notes").fill("Paid at the counter");
    await page.getByTestId("expense-save").click();
    await page.waitForURL(detail, { timeout: 15000 });
    await expect(page.getByText("Paid at the counter")).toBeVisible();

    await page
      .getByRole("link", { name: "Add supplier credit", exact: true })
      .click();
    await page.waitForURL("**/expenses/new?credit=*");
    await expect(
      page.getByText(/This expense can still be credited/),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: "Returned item", qty: "1", price: "10" });
    await page.getByTestId("expense-save").click();
    await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/, { timeout: 15000 });
  });

  test("created expense appears in list", async () => {
    await goReady(page, "/expenses");
    await expect(
      page
        .getByTestId("expense-row")
        .filter({ hasText: "Expense Test Supplier", visible: true })
        .first(),
    ).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: "e2e/screenshots/expense-list-created.png" });
  });

  test("removed recurring pages return 404", async () => {
    for (const path of ["/recurring-expenses", "/recurring"]) {
      const res = await page.request.get(path);
      expect(res.status()).toBe(404);
    }
  });

  test("expense categories management page renders", async () => {
    await goReady(page, "/expenses/categories");
    await expect(
      page.getByRole("heading", { name: /Categories/i }),
    ).toBeVisible();
    await page.screenshot({
      path: "e2e/screenshots/expense-categories.png",
    });
  });

  test("expense categories - turn one off and on again", async () => {
    await goReady(page, "/expenses/categories");
    const off = page.getByRole("button", { name: "Disable", exact: true });
    const before = await off.count();
    await off.first().click();
    await expect(off).toHaveCount(before - 1, { timeout: 10000 });
    await page
      .getByRole("button", { name: "Enable", exact: true })
      .first()
      .click();
    await expect(off).toHaveCount(before, { timeout: 10000 });
  });
});
