import { expect, test, type Page } from "@playwright/test";
import { chooseSelectOption, registerTestUser } from "./helpers";

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
});

test.afterAll(async () => {
  // Put the shared test organisation back to "no country" for later specs.
  await page.goto("/settings/organisation");
  await page.locator('input[name="taxId"]').fill("");
  await page.locator('input[name="taxId"]').blur();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
  await page.close();
});

const save = async () => {
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
};

const trigger = (id: string) => page.locator(`[data-testid="${id}"]:visible`);

test("the tax profile shows for a Greek business and is saved with the VAT period", async () => {
  await page.goto("/settings/organisation");
  await expect(trigger("entity-type")).toHaveCount(0);

  // A Greek tax number sets the country, which unlocks the tax profile.
  await page.locator('input[name="taxId"]').fill("EL123456789");
  await page.locator('input[name="taxId"]').blur();
  await chooseSelectOption(page, trigger("vat-period"), "Monthly");
  await save();

  await page.reload();
  await chooseSelectOption(
    page,
    trigger("entity-type"),
    "Freelancer (sole trader)",
  );
  await chooseSelectOption(page, trigger("efka-category"), /^Category 3:/);
  await chooseSelectOption(page, trigger("first-year"), "Yes");
  await save();

  await page.reload();
  await expect(trigger("entity-type")).toContainText("Freelancer");
  await expect(trigger("efka-category")).toContainText("Category 3");
  await expect(trigger("first-year")).toContainText("Yes");
  // Saving the profile did not drop the VAT period.
  await expect(trigger("vat-period")).toContainText("Monthly");
});

test("setting a field back to not set clears it", async () => {
  await page.goto("/settings/organisation");
  await chooseSelectOption(page, trigger("efka-category"), "Not set");
  await save();
  await page.reload();
  await expect(trigger("efka-category")).toContainText("Not set");
  await expect(trigger("entity-type")).toContainText("Freelancer");
});
