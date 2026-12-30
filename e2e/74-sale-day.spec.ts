// One sale day, end to end, through the screens: publish an invoice, pay part
// of it, cancel that payment, pay again, credit part of it, publish and cancel
// a second invoice, then read the same day back from the list, the dashboard
// and the VAT report. The account is Greek with the US number format, so the
// figures read with a point: 248.00, 148.00, 86.00, 124.00, 150.00, 36.00.
import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import {
  chooseSelectOption,
  createContact,
  expectNoHorizontalOverflow,
  fillLineItem,
  pickClient,
} from "./helpers";
import { fillVat, savedSale } from "./sale-form";

const CLIENT = "Sale Day Client";

test.describe.configure({ mode: "serial" });

test.describe("A sale day", () => {
  let page: Page;
  let invoiceId: string;
  let creditNoteId: string;

  /**
   * One row of the totals block under the lines: the label and the amount
   * share one row div, so an amount is read from its own row, never from
   * anywhere on the page.
   */
  const totalsRow = (label: string) =>
    page
      .locator("div.w-64 > div")
      .filter({ has: page.getByText(label, { exact: true }) });

  test.beforeAll(async ({ browser, baseURL }, testInfo) => {
    page = await browser.newPage({
      baseURL,
      viewport: testInfo.project.use.viewport,
    });
    await signUp(page);

    // The Greek country, as other specs set it; its default VAT is 24%.
    await goReady(page, "/settings/organisation");
    await chooseSelectOption(
      page,
      page.getByRole("button", { name: "Country", exact: true }),
      "Greece",
    );
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    await expect(page.getByText("Changes saved successfully")).toBeVisible();

    // The English number format, so amounts read "86.00" with a point.
    await goReady(page, "/settings/general");
    await chooseSelectOption(
      page,
      page
        .getByRole("combobox")
        .filter({ hasText: /\(US\)|\(European\)|\(French/ }),
      "1,234.56 (US)",
    );
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    await expect(page.getByText("Preferences saved")).toBeVisible();

    await createContact(page, { company: CLIENT });
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("publish 2 x 100.00: INV-0001 with 248.00 open", async () => {
    await goReady(page, "/invoices/new");
    await pickClient(page, CLIENT);
    await page.getByRole("button", { name: "Add item", exact: true }).click();
    await fillLineItem(page, { name: "Consulting", qty: "2", price: "100" });
    await fillVat(page, "24");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    // Saving opens the document, /invoices/<uuid>, not the list.
    invoiceId = await savedSale(page);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "INV-0001",
    );
    // All open: the total is the open amount, no open-balance row yet.
    await expect(page.getByText("Open balance")).toBeHidden();
    await expect(totalsRow("Total")).toContainText(/248\.00/);
  });

  test("payment 100.00: 148.00 open", async () => {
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
    await expect(totalsRow("Open balance")).toContainText(/148\.00/);
  });

  test("cancel that payment: 248.00 open again", async () => {
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .getByRole("button", { name: "Cancel payment", exact: true })
      .click();
    await expect(page.getByText("Open balance")).toBeHidden({
      timeout: 15000,
    });
    await expect(totalsRow("Total")).toContainText(/248\.00/);
  });

  test("payment 100.00 again: 148.00 open", async () => {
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
    await expect(totalsRow("Open balance")).toContainText(/148\.00/);
  });

  test("credit note 50.00 + VAT from the invoice: CN-0001, 86.00 open", async () => {
    await page.getByRole("button", { name: "Issue Credit Note" }).click();
    await page.waitForURL(
      new RegExp(`/credit-notes/new\\?invoiceId=${invoiceId}`),
      {
        timeout: 15000,
      },
    );
    // The form starts with the invoice's line: 2 x 100 at 24%. Make it
    // 1 x 50 at 24%: 50.00 net, 12.00 VAT, 62.00 in total.
    await page.getByLabel("Qty", { exact: true }).first().fill("1");
    await page.getByLabel("Unit price", { exact: true }).first().fill("50");
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    creditNoteId = await savedSale(page, "credit-notes");
    await expect(
      page.getByRole("heading", { name: /Draft Credit Note/ }),
    ).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "CN-0001",
      { timeout: 15000 },
    );
    // The invoice now carries 248.00 total, 100.00 paid, 62.00 credited.
    // "Open balance" stands twice now, in the totals and in the credit
    // section; read it from the credit section row and its amount there.
    await goReady(page, `/invoices/${invoiceId}`);
    const credit = page.getByRole("region", { name: "Credit notes" });
    await expect(
      credit.getByText("Open balance").locator("xpath=following-sibling::dd"),
    ).toContainText(/86\.00/);
  });

  test("publish 1 x 100.00: INV-0002 with 124.00 open, then cancel it", async () => {
    await goReady(page, "/invoices/new");
    await pickClient(page, CLIENT);
    await page.getByRole("button", { name: "Add item", exact: true }).click();
    await fillLineItem(page, { name: "Consulting", qty: "1", price: "100" });
    await fillVat(page, "24");
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await savedSale(page);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "INV-0002",
    );
    await expect(totalsRow("Total")).toContainText(/124\.00/);
    await page
      .getByRole("button", { name: "Cancel Invoice", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Cancel Invoice", exact: true })
      .click();
    await expect(page.getByText("Cancelled", { exact: true })).toBeVisible({
      timeout: 15000,
    });
  });

  test("the list shows two rows: 86.00 open and Cancelled", async () => {
    await goReady(page, "/invoices");
    const rows = page.locator("tbody tr").filter({ hasText: CLIENT });
    await expect(rows).toHaveCount(2, { timeout: 15000 });
    const first = rows.filter({ hasText: "INV-0001" });
    await expect(first.getByTestId("open-balance")).toContainText(/86\.00/);
    const second = rows.filter({ hasText: "INV-0002" });
    await expect(second).toContainText("Cancelled");
  });

  test("the dashboard shows revenue 150.00 and outstanding 86.00", async () => {
    await goReady(page, "/dashboard");
    const kpi = (label: string) =>
      page
        .locator("div.rounded-2xl")
        .filter({ has: page.getByText(label, { exact: true }) })
        .filter({ has: page.getByTestId("kpi-value") })
        .last()
        .getByTestId("kpi-value");
    await expect(kpi("Revenue")).toContainText(/150\.00/, { timeout: 15000 });
    await expect(kpi("Outstanding")).toContainText(/86\.00/);
  });

  test("the VAT report of this month shows 36.00 output VAT", async () => {
    await goReady(page, "/reports/vat");
    await page.getByRole("button", { name: "This Month", exact: true }).click();
    const output = page
      .getByRole("heading", { name: "Output VAT (Sales)" })
      .locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]");
    const total = output
      .locator("tr")
      .filter({ hasText: "Total" })
      .locator("td")
      .last();
    await expect(total).toContainText(/36\.00/, { timeout: 15000 });
  });

  test("no sideways scroll at 390 px on the invoice, the list and the credit note", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await goReady(page, `/invoices/${invoiceId}`);
      await expectNoHorizontalOverflow(page);
      await goReady(page, "/invoices");
      await expectNoHorizontalOverflow(page);
      await goReady(page, `/credit-notes/${creditNoteId}`);
      await expectNoHorizontalOverflow(page);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });
});
