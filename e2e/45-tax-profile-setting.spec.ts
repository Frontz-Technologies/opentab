import type { Page } from "@playwright/test";
import { expect, test, signUp, goReady, reloadHydrated } from "./fixtures";
import { chooseSelectOption, saveDummyAiKey } from "./helpers";

// The tests build on each other: one failure reruns the whole group.
test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await signUp(page);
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
  await goReady(page, "/settings/organisation");

  // A Greek tax number sets the country, which unlocks the tax profile.
  const taxId = page.locator('input[name="taxId"]:visible');
  await taxId.fill("EL123456789");
  await taxId.blur();
  await expect(trigger("vat-period")).toBeVisible();
  await chooseSelectOption(page, trigger("vat-period"), "Monthly");
  await save();

  await reloadHydrated(page);
  await chooseSelectOption(
    page,
    trigger("entity-type"),
    "Freelancer (sole trader)",
  );
  await chooseSelectOption(page, trigger("efka-category"), /^Category 3:/);
  await chooseSelectOption(page, trigger("first-year"), "Yes");
  await save();

  await reloadHydrated(page);
  await expect(trigger("entity-type")).toContainText("Freelancer");
  await expect(trigger("efka-category")).toContainText("Category 3");
  await expect(trigger("first-year")).toContainText("Yes");
  // Saving the profile did not drop the VAT period.
  await expect(trigger("vat-period")).toContainText("Monthly");
});

test("setting a field back to not set clears it", async () => {
  await goReady(page, "/settings/organisation");
  await chooseSelectOption(page, trigger("efka-category"), "Not set");
  await save();
  await reloadHydrated(page);
  await expect(trigger("efka-category")).toContainText("Not set");
  await expect(trigger("entity-type")).toContainText("Freelancer");
});

test("a save from an older tab does not undo what another tab saved", async () => {
  // A second tab of the same signed-in user (the shared page has its own
  // context, so a new context carries over its session).
  const staleContext = await page
    .context()
    .browser()!
    .newContext({
      storageState: await page.context().storageState(),
      baseURL: new URL(page.url()).origin,
      viewport: page.viewportSize() ?? undefined,
    });
  const stale = await staleContext.newPage();
  await goReady(stale, "/settings/organisation");
  await expect(
    stale.locator('[data-testid="vat-period"]:visible'),
  ).toBeVisible();

  await goReady(page, "/settings/organisation");
  await chooseSelectOption(page, trigger("efka-category"), /^Category 3:/);
  await save();

  // The older tab changes only the VAT period.
  await chooseSelectOption(
    stale,
    stale.locator('[data-testid="vat-period"]:visible'),
    "Quarterly",
  );
  await stale
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(stale.getByText("Changes saved successfully")).toBeVisible();
  await staleContext.close();

  await reloadHydrated(page);
  await expect(trigger("vat-period")).toContainText("Quarterly");
  await expect(trigger("efka-category")).toContainText("Category 3");
  await expect(trigger("entity-type")).toContainText("Freelancer");
});

test("emptying the tax ID keeps the country", async () => {
  await goReady(page, "/settings/organisation");
  const taxId = page.locator('input[name="taxId"]:visible');
  await taxId.fill("");
  await taxId.blur();
  await save();
  await reloadHydrated(page);
  // The tax profile only shows for a business with a country.
  await expect(trigger("entity-type")).toBeVisible();
});

test("a partnership can be chosen, relabels the first-year field and is kept", async () => {
  await goReady(page, "/settings/organisation");
  // A freelancer sees the plain label and no partnership help.
  await expect(
    page.getByText("First year of business").locator("visible=true"),
  ).toBeVisible();
  await expect(
    page.getByText("A conversion or a merger").locator("visible=true"),
  ).toHaveCount(0);

  await chooseSelectOption(
    page,
    trigger("entity-type"),
    "General partnership (ΟΕ)",
  );
  await expect(
    page
      .getByText("New partnership (first three years)")
      .locator("visible=true"),
  ).toBeVisible();
  await expect(
    page
      .getByText(/A conversion or a merger does not count/)
      .locator("visible=true"),
  ).toBeVisible();
  await expect(
    page.getByText(/halves the advance tax payment/).locator("visible=true"),
  ).toBeVisible();
  await chooseSelectOption(page, trigger("first-year"), "Yes");
  await save();

  await reloadHydrated(page);
  await expect(trigger("entity-type")).toContainText("General partnership");
  await expect(trigger("first-year")).toContainText("Yes");
  await expect(
    page
      .getByText("New partnership (first three years)")
      .locator("visible=true"),
  ).toBeVisible();

  // The limited partnership is the other option.
  await chooseSelectOption(
    page,
    trigger("entity-type"),
    "Limited partnership (ΕΕ)",
  );
  await save();
  await reloadHydrated(page);
  await expect(trigger("entity-type")).toContainText("Limited partnership");
});

test("the assistant's set-aside estimate shows the partnership caveat", async () => {
  await saveDummyAiKey(page);
  await goReady(page, "/dashboard");
  await page.getByRole("button", { name: "Open AI assistant" }).click();
  await page
    .getByPlaceholder(/Ask about revenue/)
    .fill("[e2e:tool:get_tax_set_aside] how much should I set aside?");
  await page.getByRole("button", { name: "Send message" }).click();

  const card = page
    .getByTestId("ai-assistant-message")
    .last()
    .getByTestId("tool-card");
  await expect(card).toContainText("Tax set-aside estimate");
  await expect(card).toContainText("22% income tax rate");
});

test("the business type can be switched back to a freelancer", async () => {
  await goReady(page, "/settings/organisation");
  await chooseSelectOption(
    page,
    trigger("entity-type"),
    "Freelancer (sole trader)",
  );
  await save();
  await reloadHydrated(page);
  await expect(trigger("entity-type")).toContainText("Freelancer");
  await expect(
    page.getByText("First year of business").locator("visible=true"),
  ).toBeVisible();
  await expect(
    page.getByText("A conversion or a merger").locator("visible=true"),
  ).toHaveCount(0);
});
