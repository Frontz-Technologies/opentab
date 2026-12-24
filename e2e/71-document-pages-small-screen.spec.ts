import { test, expect } from "./fixtures";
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
    await page.setViewportSize({ width: 375, height: 700 });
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
});
