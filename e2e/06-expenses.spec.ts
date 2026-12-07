import { test, expect, type Page } from "@playwright/test";
import {
  registerTestUser,
  loginTestUser,
  createContact,
  pickSupplier,
  pickFirstCategory,
  fillLineItem,
} from "./helpers";

// retries:1 mitigates a dev-server instability class (socket hang-up
// / page-closed mid-navigation on the auth redirect chain).
// Short-term — the real fix is a separate investigation into HMR
// recompile / shared apiRequestContext keep-alive.
test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Expenses", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await registerTestUser(page);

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
    await page.goto("/expenses");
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

    // Save
    await page.getByRole("button", { name: /Save/i }).click();
    await page.waitForURL("**/expenses", { timeout: 15000 });
  });

  test("created expense appears in list", async () => {
    if (!page.url().endsWith("/expenses")) {
      await page.goto("/expenses");
    }
    // The expense should show the supplier name or description
    await expect(
      page
        .getByText("Expense Test Supplier")
        .or(page.getByText("Office supplies purchase"))
        .first(),
    ).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: "e2e/screenshots/expense-list-created.png" });
  });

  test("recurring expenses page renders", async () => {
    await page.goto("/recurring-expenses");
    await expect(
      page.getByRole("heading", { name: /Recurring Expenses/i }),
    ).toBeVisible();
    await page.screenshot({
      path: "e2e/screenshots/recurring-expenses.png",
    });
  });

  test("expense categories management page renders", async () => {
    await page.goto("/expenses/categories");
    await expect(
      page.getByRole("heading", { name: /Categories/i }),
    ).toBeVisible();
    await page.screenshot({
      path: "e2e/screenshots/expense-categories.png",
    });
  });
});
