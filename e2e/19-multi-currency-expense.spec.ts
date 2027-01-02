import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import {
  createContact,
  fillLineItem,
  pickSupplier,
  pickFirstCategory,
} from "./helpers";
import { fillVat } from "./sale-form";

// A missing rate is fetched live, so without outbound HTTPS the test fails, not passes falsely.
// The issue date stays today to avoid weekend and holiday gaps in the rates.
test.describe.configure({ mode: "serial" });

test.describe("Multi-currency expense happy path", () => {
  let page: Page;
  let expenseDetailUrl: string | null = null;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);

    await createContact(page, {
      company: "FX Test Supplier (USD)",
      email: "fx-supplier@test.com",
      type: "supplier",
    });
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("USD expense in EUR-base org snapshots ECB rate and shows base equivalent", async () => {
    await goReady(page, "/expenses/new");

    // The currency trigger shows the placeholder or the org default, "EUR — Euro".
    const currencyTrigger = page
      .locator('button[aria-haspopup="listbox"]')
      .filter({ hasText: /^(EUR\s*—|Select currency)/ })
      .first();
    await expect(currencyTrigger).toBeVisible();
    await currencyTrigger.click();

    // 2. The Popover renders a CommandInput + CommandItems in a
    //    portal. Type "USD" to filter, then click the matching item.
    await page.getByPlaceholder(/Search currencies/i).fill("USD");
    await page.getByRole("option", { name: /USD\s+—\s+US Dollar/ }).click();

    // The trigger label should now read "USD — US Dollar".
    await expect(
      page
        .locator('button[aria-haspopup="listbox"]')
        .filter({ hasText: /^USD\s*—/ })
        .first(),
    ).toBeVisible();

    // 3. Pick the supplier (free-text combobox) and the required category.
    await pickSupplier(page, "FX Test Supplier (USD)");
    await pickFirstCategory(page);

    // 4. Add a single line item priced in USD.
    await page.getByRole("button", { name: /Add item/i }).click();
    await fillLineItem(page, {
      name: "Cloud hosting (USD)",
      qty: "1",
      price: "100",
    });
    await fillVat(page, "0");

    // 5. The expense date defaults to today; the form fills the rate of that
    //    date and says where it comes from.
    await expect(page.locator("#sale-rate")).toHaveValue(/^\d/, {
      timeout: 15_000,
    });

    // 6. Submit: a saved expense opens.
    await page.getByTestId("expense-save").click();
    await page.waitForURL(/\/expenses\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    await goReady(page, "/expenses");
    const listRow = page
      .getByTestId("expense-row")
      .filter({ hasText: "FX Test Supplier (USD)", visible: true })
      .first();
    await expect(listRow).toContainText(/\$\s?100[.,]00/);
    await expect(listRow).toContainText(/≈\s*€/);

    // 8. Drill into the expense detail page and assert the same
    //    composite render appears in the totals block.
    await listRow.click();
    await page.waitForURL(/\/expenses\/[a-z0-9-]+$/i, { timeout: 10_000 });
    expenseDetailUrl = page.url();

    await expect(page.getByText(/\$\s?100[.,]00/).first()).toBeVisible();
    await expect(page.getByText(/≈\s*€\s?\d/).first()).toBeVisible();
  });

  test("expense detail page persists the snapshot rate across reloads", async () => {
    test.skip(!expenseDetailUrl, "previous test did not capture a detail URL");
    await goReady(page, expenseDetailUrl!);
    // From the stored exchange_rate, not a new rate lookup.
    await expect(page.getByText(/\$\s?100[.,]00/).first()).toBeVisible();
    await expect(page.getByText(/≈\s*€\s?\d/).first()).toBeVisible();
  });
});
