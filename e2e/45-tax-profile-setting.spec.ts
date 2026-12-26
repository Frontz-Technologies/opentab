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
  // A freelancer is asked for the first year with business income.
  await expect(
    page.getByText("First year with business income", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Year of the start declaration", { exact: true }),
  ).toHaveCount(0);
  await trigger("business-start-year").fill("2024");
  await save();

  await reloadHydrated(page);
  await expect(trigger("entity-type")).toContainText("Freelancer");
  await expect(trigger("efka-category")).toContainText("Category 3");
  await expect(trigger("business-start-year")).toHaveValue("2024");
  await expect(trigger("business-start-year-missing")).toHaveCount(0);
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
  await expect(trigger("business-start-year")).toHaveValue("2024");

  // Clearing the year removes it.
  await trigger("business-start-year").fill("");
  await save();
  await reloadHydrated(page);
  await expect(trigger("business-start-year")).toHaveValue("");
  // With no year the form says the full advance is assumed.
  await expect(trigger("business-start-year-missing")).toContainText(
    "full advance is assumed",
  );

  // A year in the future is refused with a reason the user can read.
  await trigger("business-start-year").fill(
    String(new Date().getFullYear() + 2),
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(
    page.getByText("The year cannot be later than this year."),
  ).toBeVisible();

  await trigger("business-start-year").fill("2024");
  await save();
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

test("a partnership can be chosen, shows the conversion switch and is kept", async () => {
  await goReady(page, "/settings/organisation");
  // A freelancer has no conversion or merger switch.
  await expect(trigger("business-start-year")).toHaveValue("2024");
  await expect(trigger("conversion-or-merger")).toHaveCount(0);

  await chooseSelectOption(
    page,
    trigger("entity-type"),
    "General partnership (ΟΕ)",
  );
  // A company or partnership is asked for the year of the start declaration.
  await expect(
    page.getByText("Year of the start declaration", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("First year with business income", { exact: true }),
  ).toHaveCount(0);
  await expect(trigger("conversion-or-merger")).toContainText("No");
  await chooseSelectOption(page, trigger("conversion-or-merger"), "Yes");
  await save();

  await reloadHydrated(page);
  await expect(trigger("entity-type")).toContainText("General partnership");
  await expect(trigger("conversion-or-merger")).toContainText("Yes");
  await expect(trigger("business-start-year")).toHaveValue("2024");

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
    .fill(
      "[e2e:tool:report:insight:get_tax_set_aside] how much should I set aside?",
    );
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
  await expect(trigger("business-start-year")).toHaveValue("2024");
  await expect(trigger("conversion-or-merger")).toHaveCount(0);
  await expect(
    page.getByText("First year with business income", { exact: true }),
  ).toBeVisible();
});
