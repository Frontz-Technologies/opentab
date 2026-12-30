import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact, pickClient, fillLineItem } from "./helpers";
import { savedSale } from "./sale-form";

test.describe.configure({ mode: "serial" });

test.describe("Quote line check", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
    await createContact(page, {
      company: "Quote Test Client",
      email: "quote-client@test.com",
    });
    await goReady(page, "/quotes/new");
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("a line with an empty quantity is refused at the line", async () => {
    await pickClient(page, "Quote Test Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, { name: "Consulting", qty: "2", price: "100" });
    await page.getByLabel("Qty", { exact: true }).last().fill("");

    await page.getByRole("button", { name: /Save draft/i }).click();

    const qty = page.getByLabel("Qty", { exact: true }).last();
    await expect(qty).toHaveAttribute("aria-invalid", "true");
    await expect(qty).toBeFocused();
    await expect(
      page.getByText(
        "Enter a quantity: a number up to 99,999,999 with up to 4 decimals.",
      ),
    ).toBeVisible();
    expect(page.url()).toContain("/quotes/new");
  });

  test("the total on the screen is the saved total", async () => {
    await page.getByLabel("Qty", { exact: true }).last().fill("3");
    await page.getByLabel("Tax %", { exact: true }).last().fill("20");
    // 3 x 100 plus 20% VAT.
    await expect(page.getByText(/360[.,]00/).last()).toBeVisible();

    await page.getByRole("button", { name: /Save draft/i }).click();
    await savedSale(page, "quotes");
    await expect(page.getByText(/360[.,]00/).first()).toBeVisible();
  });
});
