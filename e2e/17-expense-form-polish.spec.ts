import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  mockReceiptExtraction,
  RECEIPT_PNG,
  registerTestUser,
} from "./helpers";

test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Expense form polish", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await registerTestUser(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  // The supplier invoice # input has no name or placeholder; find it by its label.
  const supplierInvoiceInput = () =>
    page.getByText("Supplier invoice #").locator("..").locator("input");

  test("clear-all button is disabled while the form is pristine", async () => {
    await page.goto("/expenses/new");
    const clearAll = page.getByRole("button", { name: "Clear all" });
    await expect(clearAll).toBeVisible();
    await expect(clearAll).toBeDisabled();
  });

  test("clear-all opens an in-app confirm dialog and resets fields on Discard", async () => {
    // Fill the supplier-name + supplier invoice number to mark the form dirty.
    await page.getByPlaceholder("Select or type a supplier").fill("Acme Test");
    await supplierInvoiceInput().fill("INV-2026-001");

    const clearAll = page.getByRole("button", { name: "Clear all" });
    await expect(clearAll).toBeEnabled();
    await clearAll.click();

    // Confirm dialog from the design system, not native confirm().
    await expect(
      page.getByRole("heading", { name: "Clear everything?" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Discard" }).click();

    // Fields cleared after confirm.
    await expect(
      page.getByPlaceholder("Select or type a supplier"),
    ).toHaveValue("");
    await expect(supplierInvoiceInput()).toHaveValue("");
  });

  test("unsaved-changes navigation guard renders the in-app modal, not a native confirm", async () => {
    // Make the form dirty again.
    await page
      .getByPlaceholder("Select or type a supplier")
      .fill("Dirty supplier");

    // Sidebar lives outside the form. Clicking a sidebar link should be
    // intercepted by the UnsavedChangesGuard component.
    const sidebar = page.locator('[data-slot="sidebar"]');
    const dashboardLink = sidebar.locator('a[href="/dashboard"]');
    await dashboardLink.click();

    await expect(
      page.getByRole("heading", { name: "Discard unsaved changes?" }),
    ).toBeVisible();

    // Cancel keeps the user on /expenses/new, dirty state intact.
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/expenses\/new/);
    await expect(
      page.getByPlaceholder("Select or type a supplier"),
    ).toHaveValue("Dirty supplier");
  });

  // Receipt-extraction inline preview state. The upload action is mocked
  // (mockReceiptExtraction), so no AI provider is called.
  const readData = {
    vendorName: "Receipt Shop",
    vendorVat: "EL123456789",
    date: "2020-02-10",
    totalAmount: null,
    currency: "GBP",
    description: "Mocked description",
    categoryId: null,
    lineItems: [],
  };
  const receiptFile = {
    name: "receipt.png",
    mimeType: "image/png",
    buffer: RECEIPT_PNG,
  };
  const supplierInput = () =>
    page.getByPlaceholder("Select or type a supplier");
  const vatInput = () => page.getByPlaceholder("VAT / Tax ID");
  const dateButton = () => page.getByRole("button", { name: "Expense date" });
  const currencyButton = (code: string) =>
    page
      .locator('button[aria-haspopup="listbox"]')
      .filter({ hasText: new RegExp(`^${code}\\s*—`) })
      .first();
  const previewWrapper = (inner: Locator) =>
    page.locator('[class*="outline-primary/15"]').filter({ has: inner });

  async function chooseCurrency(from: string, to: string, name: RegExp) {
    await currencyButton(from).click();
    await page.getByPlaceholder(/Search currencies/i).fill(to);
    await page.getByRole("option", { name }).click();
  }

  async function readReceipt() {
    await page.locator('input[type="file"]').setInputFiles(receiptFile);
    await expect(page.getByText(/we found data/i)).toBeVisible();
  }

  test.afterEach(async () => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    // Leave a clean form so the next goto meets no unsaved-changes guard.
    // The button's enabled state follows the form state a render later, so a
    // single isEnabled() check can be stale by the time click() runs; the old
    // code then waited on a disabled button until the 60 s test timeout. Retry
    // the whole read-then-click step instead, with a short click timeout.
    const clearAll = page.getByRole("button", { name: "Clear all" });
    await expect(async () => {
      if ((await clearAll.count()) === 0 || (await clearAll.isDisabled())) {
        return;
      }
      await clearAll.click({ timeout: 1_000 });
      await page.getByRole("button", { name: "Discard" }).click();
    }).toPass({ timeout: 10_000 });
  });

  test("Apply commits the receipt-extraction preview", async () => {
    await mockReceiptExtraction(page, readData);
    await page.goto("/expenses/new");
    await readReceipt();

    await expect(previewWrapper(supplierInput())).toHaveCount(1);
    await page.getByRole("button", { name: "Apply", exact: true }).click();

    await expect(previewWrapper(supplierInput())).toHaveCount(0);
    await expect(supplierInput()).toHaveValue("Receipt Shop");
    await expect(vatInput()).toHaveValue("EL123456789");
  });

  test("Ignore reverts the receipt-extraction preview", async () => {
    await mockReceiptExtraction(page, readData);
    await page.goto("/expenses/new");
    await readReceipt();

    await page.getByRole("button", { name: "Ignore", exact: true }).click();

    await expect(supplierInput()).toHaveValue("");
    await expect(page.locator('[class*="outline-primary/15"]')).toHaveCount(0);
  });

  test("single-field edit exits one preview without committing the rest", async () => {
    await mockReceiptExtraction(page, readData);
    await page.goto("/expenses/new");
    await readReceipt();

    await expect(previewWrapper(supplierInput())).toHaveCount(1);
    await expect(previewWrapper(dateButton())).toHaveCount(1);

    await supplierInput().fill("Manual override");

    await expect(previewWrapper(supplierInput())).toHaveCount(0);
    await expect(previewWrapper(dateButton())).toHaveCount(1);

    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(supplierInput()).toHaveValue("Manual override");
  });

  test("reading a receipt keeps the name, date and currency the user set", async () => {
    await mockReceiptExtraction(page, readData);
    await page.goto("/expenses/new");

    await supplierInput().fill("Typed Shop");
    const day = String(new Date().getDate() === 15 ? 16 : 15);
    await dateButton().click();
    await page
      .getByRole("gridcell")
      .filter({ hasText: new RegExp(`^${day}$`) })
      .first()
      .click();
    const chosenDate = (await dateButton().innerText()).trim();
    // Change the currency and back to the org default: it still counts as typed.
    await chooseCurrency("EUR", "USD", /USD\s+—\s+US Dollar/);
    await chooseCurrency("USD", "EUR", /EUR\s+—\s+Euro/);

    await readReceipt();

    await expect(supplierInput()).toHaveValue("Typed Shop");
    await expect(vatInput()).toHaveValue("");
    await expect(dateButton()).toHaveText(chosenDate);
    await expect(currencyButton("EUR")).toBeVisible();
    await expect(page.locator("textarea").first()).toHaveValue(
      "Mocked description",
    );
  });

  test("a failed read leaves the file input empty, so the same file reads again", async () => {
    await page.goto("/expenses/new");
    let aborted = false;
    await page.route("**/expenses/new", async (route) => {
      const request = route.request();
      const isUpload =
        request.method() === "POST" &&
        !!request.headers()["next-action"] &&
        !!request.headers()["content-type"]?.startsWith("multipart/form-data");
      if (isUpload && !aborted) {
        aborted = true;
        await route.abort();
        return;
      }
      await route.continue();
    });

    const input = page.locator('input[type="file"]');
    await input.setInputFiles(receiptFile);
    await expect(
      page.getByRole("alert").filter({ hasText: "Could not change the file" }),
    ).toBeVisible();
    expect(
      await input.evaluate((el: HTMLInputElement) => el.files?.length),
    ).toBe(0);

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await mockReceiptExtraction(page, readData);
    await input.setInputFiles(receiptFile);
    await expect(page.getByText(/we found data/i)).toBeVisible();
    await expect(supplierInput()).toHaveValue("Receipt Shop");
  });

  test("removing the attachment drops the values read from it", async () => {
    await mockReceiptExtraction(page, readData);
    await page.goto("/expenses/new");
    await readReceipt();
    await expect(supplierInput()).toHaveValue("Receipt Shop");

    await page.getByRole("button", { name: "Remove", exact: true }).click();

    await expect(supplierInput()).toHaveValue("");
    await expect(vatInput()).toHaveValue("");
    await expect(page.locator("textarea").first()).toHaveValue("");
  });

  test("a name typed while the preview is open leaves the receipt's VAT out", async () => {
    await mockReceiptExtraction(page, readData);
    await page.goto("/expenses/new");
    await readReceipt();
    await expect(vatInput()).toHaveValue("EL123456789");

    // Focusing the VAT field must not take the receipt's VAT out of the preview.
    await vatInput().click();
    await supplierInput().fill("Typed After Read");
    await expect(vatInput()).toHaveValue("");
    await page.getByRole("button", { name: "Apply", exact: true }).click();

    await expect(supplierInput()).toHaveValue("Typed After Read");
    await expect(vatInput()).toHaveValue("");
  });

  test("a second receipt after removing the first does not mix with it", async () => {
    const unitPrice = () => page.getByLabel("Unit price").first();
    await mockReceiptExtraction(page, { ...readData, totalAmount: "12.40" });
    await page.goto("/expenses/new");
    await readReceipt();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(supplierInput()).toHaveValue("Receipt Shop");
    await expect(unitPrice()).toHaveValue(/^12[.,]40$/);
    // Ticking the box recalculates the row without the user typing in it.
    await page.getByText("Prices include VAT").click();

    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(supplierInput()).toHaveValue("");
    await expect(vatInput()).toHaveValue("");
    await expect(page.locator("textarea").first()).toHaveValue("");

    await page.unrouteAll({ behavior: "ignoreErrors" });
    await mockReceiptExtraction(page, {
      ...readData,
      vendorName: "Second Shop",
      vendorVat: "EL999999999",
      currency: "USD",
      description: "Second description",
      totalAmount: "20.00",
    });
    await readReceipt();
    await page.getByRole("button", { name: "Apply", exact: true }).click();

    await expect(supplierInput()).toHaveValue("Second Shop");
    await expect(vatInput()).toHaveValue("EL999999999");
    await expect(page.locator("textarea").first()).toHaveValue(
      "Second description",
    );
    await expect(currencyButton("USD")).toBeVisible();
    await expect(unitPrice()).toHaveValue(/^20[.,]00$/);
  });

  test("removing the attachment keeps a description the user edited", async () => {
    await mockReceiptExtraction(page, readData);
    await page.goto("/expenses/new");
    await readReceipt();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await page.locator("textarea").first().fill("Mine");

    await page.getByRole("button", { name: "Remove", exact: true }).click();

    await expect(page.locator("textarea").first()).toHaveValue("Mine");
    await expect(supplierInput()).toHaveValue("");
    await expect(vatInput()).toHaveValue("");
  });

  test("values typed while the receipt is being read are kept", async () => {
    await mockReceiptExtraction(page, readData, { delayMs: 1500 });
    await page.goto("/expenses/new");

    await page.locator('input[type="file"]').setInputFiles(receiptFile);
    await supplierInput().fill("Typed During Read");
    await expect(page.getByText(/we found data/i)).toBeVisible();

    await expect(supplierInput()).toHaveValue("Typed During Read");
    await expect(vatInput()).toHaveValue("");
  });
});
