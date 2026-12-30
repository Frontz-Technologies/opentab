import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";
import { fillVat, savedSale } from "./sale-form";

test.describe.configure({ mode: "serial" });

test.describe("Credit note line check", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
    await createContact(page, {
      company: "Credit Test Client",
      email: "credit-client@test.com",
    });
    // A credit note starts from an issued invoice: issue one, then open the
    // credit note form over it, so its lines come from the invoice.
    await goReady(page, "/invoices/new");
    await pickClient(page, "Credit Test Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: "Refund", qty: "2", price: "100" });
    await fillVat(page, "24");
    await page.getByRole("button", { name: /^Publish$/ }).click();
    const invoiceId = await savedSale(page);
    await goReady(page, `/credit-notes/new?invoiceId=${invoiceId}`);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("a line with an empty rate is refused at the line", async () => {
    await fillVat(page, "");

    await page.getByRole("button", { name: "Save draft" }).click();

    const rate = page.getByLabel("Tax %", { exact: true }).last();
    await expect(rate).toHaveAttribute("aria-invalid", "true");
    await expect(rate).toBeFocused();
    await expect(page.getByText(/^Enter a VAT rate/)).toBeVisible();
    expect(page.url()).toContain("/credit-notes/new");
  });

  test("the total on the screen is the saved total", async () => {
    await fillVat(page, "20");
    // 2 x 100 plus 20% VAT.
    await expect(page.getByText(/240[,.]00/).last()).toBeVisible();

    await page.getByRole("button", { name: "Save draft" }).click();
    await savedSale(page, "credit-notes");
    await expect(page.getByText(/240[,.]00/).first()).toBeVisible();
  });
});
