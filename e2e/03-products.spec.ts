import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { chooseSelectOption } from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Products", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("products list page shows empty state", async () => {
    await goReady(page, "/products");
    await expect(
      page.getByRole("heading", { name: "Products & Services" }),
    ).toBeVisible();
    await expect(page.getByText("No products yet")).toBeVisible();
    // Two "Add Product" links render (desktop header CTA + mobile nav).
    // Asserting at least one is visible is the right semantics here.
    await expect(
      page.getByRole("link", { name: "Add Product" }).first(),
    ).toBeVisible();
  });

  test("products list has search and inactive toggle", async () => {
    await expect(page.getByPlaceholder("Search products...")).toBeVisible();
    await expect(page.getByText("Show inactive")).toBeVisible();
  });

  test("navigate to create product page", async () => {
    await page.getByRole("link", { name: "Add Product" }).first().click();
    await page.waitForURL("**/products/new");
    await expect(
      page.getByRole("heading", { name: "Add Product" }),
    ).toBeVisible();
  });

  test("product form has all required fields", async () => {
    await expect(page.locator('input[name="name"]')).toBeVisible();
    await expect(page.locator('textarea[name="description"]')).toBeVisible();
    // Unit price is a MoneyInput (aria-label) with a hidden mirror input;
    // unit and tax category are Radix Selects (role=combobox).
    await expect(page.getByLabel("Unit price", { exact: true })).toBeVisible();
    await expect(page.locator("form").getByRole("combobox")).not.toHaveCount(0);
  });

  test("unit dropdown has correct options", async () => {
    const unitSelect = page.locator("form").getByRole("combobox").nth(0);
    await unitSelect.click();
    await expect(page.getByRole("option")).toHaveCount(6); // item, hour, day, service, kg, unit
    await page.keyboard.press("Escape");
  });

  test("tax category dropdown has correct options", async () => {
    const taxSelect = page.locator("form").getByRole("combobox").nth(1);
    await taxSelect.click();
    await expect(page.getByRole("option")).toHaveCount(6); // standard, reduced, super_reduced, zero_rated, exempt, reverse_charge
    await page.keyboard.press("Escape");
  });

  test("create a product", async () => {
    await page.locator('input[name="name"]').fill("Web Development");
    await page
      .locator('textarea[name="description"]')
      .fill("Hourly web development services");
    await page.getByLabel("Unit price", { exact: true }).fill("85");
    await chooseSelectOption(
      page,
      page.locator("form").getByRole("combobox").nth(0),
      "Hour",
    );

    await page
      .getByRole("button", { name: "Add Product", exact: true })
      .click();
    await page.waitForURL("**/products", { timeout: 10000 });
  });

  test("created product appears in list", async () => {
    if (!page.url().endsWith("/products")) {
      await goReady(page, "/products");
    }
    await expect(
      page.getByRole("link", { name: "Web Development" }),
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/85[.,]00/)).toBeVisible();
    await expect(
      page.getByRole("cell", { name: "hour", exact: true }),
    ).toBeVisible();
  });

  test("create a second product", async () => {
    await page.getByRole("link", { name: "Add Product" }).first().click();
    await page.waitForURL("**/products/new");

    await page.locator('input[name="name"]').fill("Monthly Hosting");
    await page
      .locator('textarea[name="description"]')
      .fill("Cloud hosting subscription");
    await page.getByLabel("Unit price", { exact: true }).fill("29.99");
    await chooseSelectOption(
      page,
      page.locator("form").getByRole("combobox").nth(0),
      "Service",
    );

    await page
      .getByRole("button", { name: "Add Product", exact: true })
      .click();
    await page.waitForURL("**/products", { timeout: 10000 });
  });

  test("both products appear in list", async () => {
    await expect(
      page.getByRole("link", { name: "Web Development" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Monthly Hosting" }),
    ).toBeVisible();
  });

  test("search products by name", async () => {
    await page.getByPlaceholder("Search products...").fill("Hosting");
    await expect(page.getByText("Monthly Hosting")).toBeVisible();
    await expect(page.getByText("Web Development")).not.toBeVisible();
    await page.getByPlaceholder("Search products...").clear();
  });

  test("edit product - page loads with data", async () => {
    await page.getByRole("link", { name: "Web Development" }).click();
    await page.waitForURL("**/products/**");
    await expect(
      page.getByRole("heading", { name: "Edit Product" }),
    ).toBeVisible();
    await expect(page.locator('input[name="name"]')).toHaveValue(
      "Web Development",
    );
    await expect(page.getByLabel("Unit price", { exact: true })).toHaveValue(
      /^85([.,]00)?$/,
    );
  });

  test("edit product - save changes", async () => {
    await page.locator('input[name="name"]').fill("Web Development Pro");
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    await expect(page.getByText("Product saved successfully")).toBeVisible({
      timeout: 10000,
    });

    await goReady(page, "/products");
    await expect(
      page.getByRole("link", { name: "Web Development Pro" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Web Development", exact: true }),
    ).not.toBeVisible();
    await expect(
      page.getByRole("cell", { name: "hour", exact: true }).first(),
    ).toBeVisible();
  });

  test("edit product - stored VAT rate shows, and can be cleared", async () => {
    const vatSelect = () => page.locator("form").getByRole("combobox").nth(2);
    const open = async () => {
      await goReady(page, "/products");
      await page.getByRole("link", { name: "Web Development Pro" }).click();
      await page.waitForURL("**/products/**");
    };
    const save = async () => {
      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
      await expect(page.getByText("Product saved successfully")).toBeVisible({
        timeout: 10000,
      });
    };

    await open();
    await expect(vatSelect()).toHaveText("---");
    await chooseSelectOption(page, vatSelect(), "No VAT (0%)");
    await save();

    await open();
    await expect(vatSelect()).toHaveText("No VAT (0%)");
    await chooseSelectOption(page, vatSelect(), "Use default rate");
    await save();

    await open();
    await expect(vatSelect()).toHaveText("---");
  });
});
