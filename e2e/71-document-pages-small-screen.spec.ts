import { test, expect } from "./fixtures";
import { seedSentCreditNote } from "./credit-rows";
import {
  createContact,
  expectNoHorizontalOverflow,
  fillLineItem,
  pickClient,
} from "./helpers";

test.describe("Document and import pages on a small screen", () => {
  test("invoice detail: amounts follow the number format, the assistant button covers nothing at the end", async ({
    page,
    account,
    gotoReady,
  }) => {
    void account;
    await createContact(page, { company: "Small Screen Client" });
    await gotoReady("/invoices/new");
    await pickClient(page, "Small Screen Client");
    await page.getByRole("button", { name: "Add item" }).click();
    // Whole numbers: the form reads "." as a thousands separator in the default format.
    await fillLineItem(page, { name: "Large job", qty: "1", price: "12345" });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await page.waitForURL("**/invoices", { timeout: 15000 });
    await page.getByText("Small Screen Client").first().click();
    await page.waitForURL("**/invoices/**");
    await page.setViewportSize({ width: 375, height: 700 });

    // AC-1: the line follows the default (European) format like the totals.
    const row = page.getByRole("row").filter({ hasText: "Large job" });
    await expect(row).toContainText("12.345,00");
    await expect(row).not.toContainText("12345.00");

    // AC-2: scrolled to the end, the last totals line sits above the button.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const button = page.getByRole("button", { name: "Open AI assistant" });
    const totals = page
      .locator("div")
      .filter({ has: page.getByText("Total", { exact: true }) })
      .last();
    await expect(button).toBeVisible();
    await expect
      .poll(async () => {
        const b = await button.boundingBox();
        const t = await totals.boundingBox();
        if (!b || !t) return false;
        return t.y + t.height <= b.y;
      })
      .toBe(true);
  });

  test("import page in Greek: the step bar fits and the entity is named in Greek", async ({
    page,
    account,
    gotoReady,
    baseURL,
  }) => {
    void account;
    await page.setViewportSize({ width: 390, height: 800 });
    await page
      .context()
      .addCookies([{ name: "locale", value: "el", url: baseURL! }]);
    await gotoReady("/import/invoices");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Εισαγωγή Τιμολόγια",
    );
    const last = page.locator("ol li").last();
    await expect(last).toContainText("Ολοκληρώθηκε");
    await expectNoHorizontalOverflow(page, page.locator("ol li"));
  });

  test("quote detail: seven-digit amounts do not widen the page at 375 px", async ({
    page,
    account,
    gotoReady,
  }) => {
    void account;
    await createContact(page, { company: "Quote Small Client" });
    await gotoReady("/quotes/new");
    await pickClient(page, "Quote Small Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: "Big quote", qty: "1", price: "1234567" });
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.waitForURL("**/quotes", { timeout: 15000 });
    await page.getByText("Quote Small Client").first().click();
    await page.waitForURL(/\/quotes\/[a-z0-9-]+/i);
    await page.setViewportSize({ width: 375, height: 700 });
    const row = page.getByRole("row").filter({ hasText: "Big quote" });
    await expect(row).toContainText("1.234.567,00");
    await expectNoHorizontalOverflow(page);
  });

  test("credit note detail: seven-digit amounts do not widen the page at 375 px", async ({
    page,
    account,
    gotoReady,
  }) => {
    void account;
    await createContact(page, { company: "Credit Small Client" });
    await gotoReady("/invoices/new");
    await pickClient(page, "Credit Small Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: "Big job", qty: "1", price: "2000000" });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await page.waitForURL("**/invoices", { timeout: 15000 });
    await page.getByText("Credit Small Client").first().click();
    await page.waitForURL(/\/invoices\/([a-z0-9-]+)/i);
    const invoiceId = page.url().match(/\/invoices\/([a-z0-9-]+)/i)![1];
    await seedSentCreditNote(invoiceId, "1234567.00", "CN-SMALL-1");
    await gotoReady(`/invoices/${invoiceId}`);
    await page.getByRole("link", { name: "CN-SMALL-1" }).click();
    await page.waitForURL(/\/credit-notes\/[a-z0-9-]+/i);
    await page.setViewportSize({ width: 375, height: 700 });
    await expect(page.getByText("1.234.567,00").first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
