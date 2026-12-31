import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact } from "./helpers";

test.describe.configure({ mode: "serial" });

const SEED_NAME = "Combobox Seed Supplier";
const SEED_VAT = "EL999111222";

test.describe("Supplier combobox", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);

    await createContact(page, {
      company: SEED_NAME,
      vatNumber: SEED_VAT,
      type: "supplier",
    });
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("typeahead filters and picks an existing supplier", async () => {
    await goReady(page, "/expenses/new");

    const supplierInput = page.getByPlaceholder("Select or type a supplier");
    await supplierInput.fill("Combobox");

    const option = page.getByRole("option").filter({ hasText: SEED_NAME });
    await expect(option).toBeVisible();
    await option.click();

    await expect(page.getByText(SEED_NAME)).toBeVisible();
    // The number of the company's own country may show without its prefix.
    await expect(page.getByText(SEED_VAT.slice(2))).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toBeVisible();
  });

  test("free-text + new VAT shows Add-as-contact prompt", async () => {
    await goReady(page, "/expenses/new");

    const supplierInput = page.getByPlaceholder("Select or type a supplier");
    await supplierInput.fill("BrandNew Vendor LLC");
    // Press Escape to close the popover (no match for this name)
    await supplierInput.press("Escape");

    const vatInput = page.getByPlaceholder("VAT / Tax ID");
    await vatInput.fill("EL777888999");

    // Wait for the debounced VAT-match check to settle (300ms + buffer).
    await page.waitForTimeout(800);

    await expect(
      page.getByRole("button", {
        name: /Add BrandNew Vendor LLC to your contacts/i,
      }),
    ).toBeVisible();
  });

  test("VAT matching an existing contact auto-promotes to contact-mode", async () => {
    await goReady(page, "/expenses/new");

    const supplierInput = page.getByPlaceholder("Select or type a supplier");
    await supplierInput.fill("Unrelated Free Text");
    await supplierInput.press("Escape");

    const vatInput = page.getByPlaceholder("VAT / Tax ID");
    await vatInput.fill(SEED_VAT);

    // Wait for the debounced VAT-match check + state transition.
    await expect(
      page.getByText(/VAT matches existing contact, switching to/i),
    ).toBeVisible({ timeout: 4000 });
    await expect(page.getByText(SEED_NAME).first()).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toBeVisible();
  });
});
