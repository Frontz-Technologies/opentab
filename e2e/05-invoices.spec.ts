import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact, pickClient, fillLineItem } from "./helpers";
import { fillVat, publishDraft, savedSale } from "./sale-form";

test.describe.configure({ mode: "serial" });

test.describe("Invoices", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);

    // Ensure a client contact exists for invoice creation
    await createContact(page, {
      company: "Invoice Test Client",
      email: "client@test.com",
    });

    // Ensure a product exists for line items
    await goReady(page, "/products/new");
    await page.locator('input[name="name"]').fill("Test Service");
    await page.getByLabel("Unit price", { exact: true }).fill("100");
    await page
      .getByRole("button", { name: "Add Product", exact: true })
      .click();
    await page.waitForURL("**/products", { timeout: 15000 });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("invoices list page shows empty state", async () => {
    await goReady(page, "/invoices");
    await expect(
      page.getByRole("heading", { name: "Invoices", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("No invoices yet")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "New Invoice" }).first(),
    ).toBeVisible();
  });

  test("invoices list has search and status filters", async () => {
    await expect(page.getByPlaceholder("Search invoices...")).toBeVisible();
    await expect(page.getByRole("button", { name: "All" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Draft" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Open", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Paid" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Overdue" })).toBeVisible();
  });

  test("navigate to create invoice page", async () => {
    await page.getByRole("link", { name: "New Invoice" }).first().click();
    await page.waitForURL("**/invoices/new");
    await expect(
      page.getByRole("heading", { name: "New Invoice" }),
    ).toBeVisible();
  });

  test("invoice form has client selector and line items", async () => {
    await expect(page.getByRole("heading", { name: "Client" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Line Items" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Add item" })).toBeVisible();
  });

  test("a line with an empty quantity is refused at the line", async () => {
    await pickClient(page, "Invoice Test Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Consulting work",
      qty: "2",
      price: "100",
    });
    await page.getByLabel("Qty", { exact: true }).last().fill("");

    await page
      .getByRole("button", { name: /Save|Draft/i })
      .first()
      .click();

    const qty = page.getByLabel("Qty", { exact: true }).last();
    await expect(qty).toHaveAttribute("aria-invalid", "true");
    await expect(qty).toBeFocused();
    await expect(
      page.getByText(
        "Enter a quantity: a number up to 99,999,999 with up to 4 decimals.",
      ),
    ).toBeVisible();
    expect(page.url()).toContain("/invoices/new");

    // Start the next test from a clean form.
    await goReady(page, "/invoices/new");
  });

  test("create a draft invoice with line items", async () => {
    // Select the test client
    await pickClient(page, "Invoice Test Client");

    // Add a line item manually
    await page.getByRole("button", { name: "Add item" }).click();

    // Fill line item fields
    await fillLineItem(page, {
      name: "Consulting work",
      qty: "2",
      price: "100",
    });
    // A fresh account has no country, so the line defaults to 0% VAT, which
    // cannot be published without a reason.
    await fillVat(page, "24");

    await page.screenshot({ path: "e2e/screenshots/invoice-create-form.png" });

    // Save as draft: the app opens the saved invoice, not the list.
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await savedSale(page);
  });

  test("created invoice appears in list with draft status", async () => {
    if (!page.url().endsWith("/invoices")) {
      await goReady(page, "/invoices");
    }
    await expect(page.getByText("Invoice Test Client").first()).toBeVisible({
      timeout: 10000,
    });
    await page.screenshot({ path: "e2e/screenshots/invoice-list-draft.png" });
  });

  test("open invoice detail page", async () => {
    // Click on the invoice row to open detail
    await page.getByText("Invoice Test Client").first().click();
    await page.waitForURL("**/invoices/**");

    // Should show the invoice number and draft status
    await expect(page.locator("h1").first()).toBeVisible();
    await page.screenshot({ path: "e2e/screenshots/invoice-detail-draft.png" });
  });

  test("invoice detail shows line items", async () => {
    await expect(page.getByText("Consulting work")).toBeVisible();
    // 2 x 100 at 24% VAT: the totals carry the tax.
    await expect(page.getByText(/48[,.]00/).first()).toBeVisible();
    await expect(page.getByText(/248[,.]00/).first()).toBeVisible();
  });

  test("draft invoice has Publish and Delete actions", async () => {
    // Drafts are published first; Send only appears once published.
    await expect(page.getByRole("button", { name: /Publish/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Delete/i })).toBeVisible();
  });

  test("draft invoice has Download PDF link", async () => {
    const link = page.getByRole("link", { name: "Download PDF" });
    await expect(link).toBeVisible();
    const id = page.url().match(/\/invoices\/([0-9a-f-]{36})/)![1];
    await expect(link).toHaveAttribute("href", `/api/invoices/${id}/pdf`);
  });

  test("send invoice — transition from draft to sent", async () => {
    // Publish the draft, then send it. Both use native confirm() dialogs.
    await publishDraft(page);
    await expect(
      page.getByRole("button", { name: /Send Invoice/i }),
    ).toBeVisible({ timeout: 10000 });
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /Send Invoice/i }).click();

    // The invoice is marked sent: the toast says so and Send is gone.
    await expect(page.getByText("The invoice is marked as sent.")).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page.getByRole("button", { name: /Send Invoice/i }),
    ).toBeHidden({ timeout: 10000 });

    await page.screenshot({ path: "e2e/screenshots/invoice-detail-sent.png" });
  });

  test("record a part payment, then cancel it", async () => {
    // All open: no open-balance row yet.
    await expect(page.getByText("Open balance")).toBeHidden();

    await page
      .getByRole("button", { name: "Record payment", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#pay-amount").fill("100");
    await dialog
      .getByRole("button", { name: "Record payment", exact: true })
      .click();
    await expect(page.getByText("Payment recorded")).toBeVisible({
      timeout: 15000,
    });
    await expect(dialog).toBeHidden();

    // The open amount fell: 248.00 total, 100 paid, 148 left open.
    await expect(page.getByText("Open balance")).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText(/148[,.]00/).first()).toBeVisible();

    // Cancel the payment: the open amount rises back to the full total.
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .getByRole("button", { name: "Cancel payment", exact: true })
      .click();
    await expect(page.getByText("Open balance")).toBeHidden({
      timeout: 15000,
    });
    await expect(page.getByText("Cancelled", { exact: true })).toBeVisible();

    await page.screenshot({ path: "e2e/screenshots/invoice-detail-paid.png" });
  });

  test("invoice list toolbar stacks search above filter chips at 360px", async () => {
    await page.setViewportSize({ width: 360, height: 800 });
    await goReady(page, "/invoices");

    // The search input — shadcn input or plain html input — gets a placeholder.
    const search = page.getByPlaceholder(/search|αναζήτη|buscar/i).first();
    // The filter bar is the rounded-full strip containing All / Όλα / Todo.
    const filterBar = page
      .locator("[class*='rounded-full']")
      .filter({ hasText: /All|Όλα|Todo/i })
      .first();

    await expect(search).toBeVisible();
    await expect(filterBar).toBeVisible();

    const sBox = await search.boundingBox();
    const fBox = await filterBar.boundingBox();
    if (!sBox || !fBox) throw new Error("toolbar elements not measurable");
    // Search sits above the filter bar on mobile.
    expect(sBox.y + sBox.height).toBeLessThanOrEqual(fBox.y + 4);

    // Reset for any subsequent tests in this file.
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test("new-invoice form action row stacks vertically at 360px", async () => {
    await page.setViewportSize({ width: 360, height: 900 });
    await goReady(page, "/invoices/new");
    const draftBtn = page.getByRole("button", {
      name: /save draft|αποθήκευση πρόχειρου|guardar borrador/i,
    });
    const publishBtn = page.getByRole("button", {
      name: /^publish$|^δημοσίευση$|^publicar$/i,
    });
    await expect(draftBtn).toBeVisible();
    await expect(publishBtn).toBeVisible();
    // Lock down the locale-specific copy so a rename trips the test.
    const publishName = await publishBtn.textContent();
    expect(publishName?.trim()).toMatch(/^(Publish|Δημοσίευση|Publicar)$/);
    const draftName = await draftBtn.textContent();
    expect(draftName?.trim()).toMatch(
      /^(Save draft|Αποθήκευση πρόχειρου|Guardar borrador)$/,
    );
    const draftBox = await draftBtn.boundingBox();
    const publishBox = await publishBtn.boundingBox();
    if (!draftBox || !publishBox) throw new Error("CTA buttons not measurable");
    // Publish (primary) renders above Save draft on mobile.
    expect(publishBox.y).toBeLessThan(draftBox.y);
    expect(draftBox.width).toBeGreaterThan(360 - 64);
    expect(publishBox.width).toBeGreaterThan(360 - 64);
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test("new-invoice form: inclusive-tax toggle lives in the line-items section header", async () => {
    await goReady(page, "/invoices/new");
    const toggleLabel = page.getByText(
      /Prices include VAT|Οι τιμές περιλαμβάνουν ΦΠΑ|Los precios incluyen IVA/i,
    );
    await expect(toggleLabel).toBeVisible();
    const toggleText = await toggleLabel.textContent();
    expect(toggleText?.trim()).toMatch(
      /^(Prices include VAT|Οι τιμές περιλαμβάνουν ΦΠΑ|Los precios incluyen IVA)$/,
    );
    // The toggle must NOT live in the form's top section near the currency selector.
    // Verify it sits inside the same scrollable region as the line-items table by
    // confirming it's vertically below the line-items heading.
    const itemsHeading = page
      .getByRole("heading", { level: 2 })
      .filter({ hasText: /items|προϊόντα|líneas/i })
      .first();
    const headingBox = await itemsHeading.boundingBox();
    const toggleBox = await toggleLabel.boundingBox();
    if (!headingBox || !toggleBox)
      throw new Error("can't measure heading/toggle");
    // Same row OR below the heading — never above it.
    expect(toggleBox.y).toBeGreaterThanOrEqual(headingBox.y - 4);
  });
});
