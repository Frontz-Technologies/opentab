import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady } from "./fixtures";
import {
  chooseSelectOption,
  mockReceiptExtraction,
  RECEIPT_PNG,
} from "./helpers";

const extractedData = {
  vendorName: "Example Cloud LLC",
  vendorVat: null,
  date: null,
  totalAmount: "20.00",
  currency: "USD",
  description: "Software subscription",
  categoryId: null,
  lineItems: [
    {
      name: "Software subscription",
      quantity: "1",
      unitPrice: "20",
      taxRate: "0",
    },
  ],
};

const receipt = RECEIPT_PNG;

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await signUp(page);
  await goReady(page, "/settings/organisation");
  await chooseSelectOption(
    page,
    page.getByRole("button", { name: "Country", exact: true }),
    "Greece",
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
});

test.afterAll(async () => {
  await page.close();
});

test("keeps explicit zero VAT after receipt upload and lets the user edit it", async () => {
  await goReady(page, "/expenses/new");
  const rate = page.getByRole("textbox", { name: "Tax %", exact: true });
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await expect(rate).toHaveValue("24");
  // The receipt fills the lines only while the form has none.
  await page
    .getByRole("button", { name: "Remove line 1", exact: true })
    .click();
  await expect(rate).toHaveCount(0);

  await mockReceiptExtraction(page, extractedData);

  await page.locator('input[type="file"]').setInputFiles({
    name: "software-invoice.png",
    mimeType: "image/png",
    buffer: receipt,
  });

  const line = rate.locator("xpath=ancestor::div[contains(@class,'grid')][1]");
  const total = page
    .getByText("Total", { exact: true })
    .last()
    .locator("..")
    .filter({ hasText: /^Total\s*\$/ });
  await expect(rate).toHaveValue("0");
  await expect(line.getByText(/^\$0[.,]00$/)).toBeVisible();
  await expect(line.getByText(/^\$20[.,]00$/)).toBeVisible();
  await expect(total).toContainText(/\$20[.,]00/);
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await apply.click();
  await expect(apply).toBeHidden();
  await expect(rate).toHaveValue("0");

  // 20.00 at 0% adds up to the printed total either way; the read takes it as
  // the full price, so a new rate changes the VAT inside it, not the total.
  await rate.fill("13");
  await rate.blur();
  await expect(total).toContainText(/\$20[.,]00/);
});
