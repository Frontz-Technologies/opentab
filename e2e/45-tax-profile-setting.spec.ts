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
  await page.close();
});

const save = async () => {
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
};

const trigger = (id: string) => page.locator(`[data-testid="${id}"]:visible`);

test("the tax profile shows for a Greek business and is saved with the VAT period", async () => {
  await page.goto("/settings/organisation");

  // A Greek tax number sets the country, which unlocks the tax profile.
  // An earlier spec may have set it already.
  if ((await trigger("entity-type").count()) === 0) {
    const taxId = page.locator('input[name="taxId"]:visible');
    await taxId.fill("EL123456789");
    await taxId.blur();
  }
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
