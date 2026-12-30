import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, reloadHydrated } from "./fixtures";
import { chooseSelectOption, createContact } from "./helpers";
import { publishSale } from "./sale-form";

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
  // A line with VAT, so a fresh organisation counts as VAT registered. A
  // fresh account has no country, so the line defaults to 0%, and a 0% line
  // cannot be published without a reason.
  await publishSale(page, {
    client: "Net Basis Client",
    name: "Consulting",
    price: "100",
    vat: "24",
  });
  // publishSale leaves the app on the saved invoice; the next test's report
  // needs this one published.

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

  await reloadHydrated(page);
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
