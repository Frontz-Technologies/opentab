import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady } from "./fixtures";
import {
  chooseSelectOption,
  mockReceiptExtraction,
  RECEIPT_PNG,
} from "./helpers";

// The upload action is mocked (mockReceiptExtraction): no AI provider is called.
const read = (over: Record<string, unknown>) => ({
  vendorName: "Corner Cafe",
  vendorVat: null,
  date: null,
  netAmount: null,
  vatAmount: null,
  currency: "EUR",
  description: "Cafe",
  categoryId: null,
  ...over,
});

const line = (name: string, unitPrice: string, taxRate: string | null) => ({
  name,
  quantity: "1",
  unitPrice,
  taxRate,
});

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

const switchBox = () =>
  page.getByRole("checkbox", { name: "Prices include VAT" });
const formTotal = () =>
  page
    .getByText("Total", { exact: true })
    .last()
    .locator("..")
    .filter({ hasText: /^Total\s*€/ });

async function fresh() {
  await goReady(page, "/expenses/new");
}

async function upload(data: Record<string, unknown>) {
  await mockReceiptExtraction(page, data);
  await page.locator('input[type="file"]').setInputFiles({
    name: "receipt.png",
    mimeType: "image/png",
    buffer: RECEIPT_PNG,
  });
}

test("a receipt whose prices add up to the total keeps that total", async () => {
  await fresh();
  await upload(
    read({
      totalAmount: "8.20",
      lineItems: [line("Coffee", "5.00", "24"), line("Pastry", "3.20", "13")],
    }),
  );
  await expect(switchBox()).toBeChecked();
  await expect(formTotal()).toContainText(/€\s?8[.,]20/);
});

test("prices before VAT leave the switch off and add the VAT", async () => {
  await fresh();
  await upload(
    read({
      totalAmount: "45.00",
      lineItems: [
        line("Paper", "21.16", "24"),
        line("Ink", "9.73", "24"),
        line("Toner", "5.40", "24"),
      ],
    }),
  );
  await expect(switchBox()).not.toBeChecked();
  // VAT is worked out once per rate on the lines' sum: 36.29 + 8.71.
  await expect(formTotal()).toContainText(/€\s?45[.,]00/);
});

test("a total without lines is not taxed again", async () => {
  await fresh();
  await upload(read({ totalAmount: "45.00", lineItems: [] }));
  await expect(switchBox()).toBeChecked();
  await expect(formTotal()).toContainText(/€\s?45[.,]00/);
});

test("Ignore keeps a line the user added", async () => {
  await fresh();
  await upload(
    read({
      totalAmount: "8.20",
      lineItems: [line("Coffee", "5.00", "24"), line("Pastry", "3.20", "13")],
    }),
  );
  await expect(switchBox()).toBeChecked();
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  const rates = page.getByRole("textbox", { name: "Tax %", exact: true });
  await expect(rates).toHaveCount(3);
  await page.getByRole("button", { name: "Ignore", exact: true }).click();
  await expect(rates).toHaveCount(1);
});
