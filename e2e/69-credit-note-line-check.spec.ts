import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact, fillLineItem } from "./helpers";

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
    await goReady(page, "/credit-notes/new");
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("a line with an empty rate is refused at the line", async () => {
    await fillLineItem(page, { name: "Refund", qty: "2", price: "100" });
    await page.getByLabel("Tax %", { exact: true }).last().fill("");

    await page.getByRole("button", { name: "Save credit note" }).click();

    const rate = page.getByLabel("Tax %", { exact: true }).last();
    await expect(rate).toHaveAttribute("aria-invalid", "true");
    await expect(rate).toBeFocused();
    await expect(page.getByText(/^Enter a VAT rate/)).toBeVisible();
    expect(page.url()).toContain("/credit-notes/new");
  });

  test("the total on the screen is the saved total", async () => {
    await page.getByLabel("Tax %", { exact: true }).last().fill("20");
    // 2 x 100 plus 20% VAT.
    await expect(page.getByText(/240[.,]00/).last()).toBeVisible();

    await page.getByRole("button", { name: "Save credit note" }).click();
    await page.waitForURL(/\/credit-notes\/(?!new)[a-z0-9-]+/i, {
      timeout: 15000,
    });
    await expect(page.getByText(/240[.,]00/).first()).toBeVisible();
  });
});
