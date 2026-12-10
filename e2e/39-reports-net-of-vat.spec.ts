import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, waitForHydration } from "./fixtures";
import {
  chooseSelectOption,
  createContact,
  fillLineItem,
  pickClient,
} from "./helpers";

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await signUp(page);
  await createContact(page, { company: "Net Basis Client" });
});

test.afterAll(async () => {
  await page.close();
});

test("a published invoice counts and the dashboard says amounts exclude VAT", async () => {
  await goReady(page, "/invoices/new");
  await pickClient(page, "Net Basis Client");
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Consulting", qty: "1", price: "100" });
  // A line with VAT, so a fresh organisation counts as VAT registered.
  await page.getByLabel("Tax %", { exact: true }).last().fill("24");
  await page.getByRole("button", { name: /^Publish$/ }).click();
  // The form returns to the list. "/invoices(/|$)" would also match /invoices/new.
  await page.waitForURL("**/invoices", { timeout: 15000 });

  // Published, not sent: it is already revenue and outstanding.
  await goReady(page, "/dashboard");
  await expect(
    page.getByText(
      "Revenue, expenses and profit exclude VAT. Outstanding includes VAT.",
    ),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/incl\. VAT/).first()).toBeVisible();
});

test("saying the business is not VAT registered changes the note", async () => {
  await goReady(page, "/settings/organisation");
  await chooseSelectOption(
    page,
    page.getByRole("combobox").filter({ hasText: "Detect automatically" }),
    "Not VAT registered",
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();

  await page.reload();
  await waitForHydration(page);
  await expect(
    page.getByRole("combobox").filter({ hasText: "Not VAT registered" }),
  ).toBeVisible();

  await goReady(page, "/dashboard");
  await expect(
    page.getByText(
      "Revenue excludes VAT. Expenses include VAT, which your business cannot reclaim. Outstanding includes VAT.",
    ),
  ).toBeVisible({ timeout: 15000 });

  await goReady(page, "/reports/pnl");
  await expect(
    page.getByText(
      "Revenue excludes VAT. Expenses include VAT, which your business cannot reclaim.",
    ),
  ).toBeVisible({ timeout: 15000 });
});
