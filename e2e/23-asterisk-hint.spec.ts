import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";

test.describe.configure({ mode: "serial" });

test.describe("Required-field hint", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("invoices/new shows the required-field hint", async () => {
    await goReady(page, "/invoices/new");
    await expect(page.getByRole("note")).toContainText(/required/i);
  });
});
