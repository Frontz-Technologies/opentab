// Dashboard widgets from the tool catalogue: revenue year to date and unpaid
// invoices, and "Ask about this" opening the chat with a question that is not
// sent. The server answers from a scripted mock model, so no key is real.
import type { Account } from "./fixtures";
import { expect, test } from "./fixtures";
import {
  chooseSelectOption,
  createContact,
  fillLineItem,
  pickClient,
  saveDummyAiKey,
} from "./helpers";
import type { Page } from "@playwright/test";

const CLIENT = "Widget Client";

// The test's own signed-in account gets one published invoice of 200.
async function setUp(page: Page, account: Account) {
  expect(account.email).toContain("@");
  await saveDummyAiKey(page);
  await createContact(page, { company: CLIENT });
  await page.goto("/invoices/new");
  await pickClient(page, CLIENT);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Consulting", qty: "1", price: "200" });
  await page.getByRole("button", { name: /^Publish$/ }).click();
  await page.waitForURL("**/invoices", { timeout: 15000 });
}

test("the dashboard shows the revenue and unpaid widgets with their basis", async ({
  page,
  account,
  gotoReady,
}) => {
  await setUp(page, account);
  // The year period, so the summary card and the year-to-date widget cover the
  // same dates whatever day of the month the test runs.
  await gotoReady("/dashboard?period=year");
  const revenue = page.getByTestId("widget-revenue");
  const unpaid = page.getByTestId("widget-unpaid");
  await expect(revenue).toContainText("Year to date", { timeout: 15000 });
  await expect(unpaid).toContainText("Now");
  await expect(revenue).toContainText("Based on what you entered");
  await expect(unpaid).toContainText("Based on what you entered");
  // Same queries as the summary cards, so the figures agree.
  const kpi = (label: string) =>
    page
      .locator("div.rounded-2xl")
      .filter({ has: page.getByText(label, { exact: true }) })
      .filter({ has: page.getByTestId("kpi-value") })
      .last()
      .getByTestId("kpi-value");
  const outstanding = await kpi("Outstanding").innerText();
  expect(outstanding).not.toMatch(/^\D*0[.,]00$/);
  await expect(unpaid.getByTestId("kpi-value")).toHaveText(outstanding);
  const revenueFigure = await kpi("Revenue").innerText();
  expect(revenueFigure).not.toMatch(/^\D*0[.,]00$/);
  await expect(revenue.getByTestId("kpi-value")).toHaveText(revenueFigure);
  await expect(unpaid).toContainText("Nothing overdue");
});

test("a new account sees no tax or VAT figure, only why", async ({
  page,
  account,
  gotoReady,
}) => {
  await setUp(page, account);
  await gotoReady("/dashboard");
  const tax = page.getByTestId("widget-tax");
  // A new account has no country yet, so there is no tax or VAT estimate
  // for it. The set-up lines are covered in unit tests.
  await expect(tax).toContainText("Not available for your country", {
    timeout: 15000,
  });
  await expect(tax.getByTestId("kpi-value")).toHaveCount(0);
  const vat = page.getByTestId("widget-vat");
  await expect(vat).toContainText("Not available for your country");
  await expect(vat.getByTestId("kpi-value")).toHaveCount(0);
});

test("a Greek freelancer with a tax profile sees a tax and a VAT figure", async ({
  page,
  account,
  gotoReady,
}) => {
  await setUp(page, account);
  await gotoReady("/settings/organisation");
  // A Greek tax number sets the country; the tax profile then unlocks.
  const taxId = page.locator('input[name="taxId"]:visible');
  await taxId.fill("EL123456789");
  await taxId.blur();
  const trigger = (id: string) => page.locator(`[data-testid="${id}"]:visible`);
  await chooseSelectOption(
    page,
    trigger("entity-type"),
    "Freelancer (sole trader)",
  );
  await chooseSelectOption(page, trigger("efka-category"), /^Category 3:/);
  await chooseSelectOption(page, trigger("first-year"), "Yes");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();

  await gotoReady("/dashboard?period=year");
  const tax = page.getByTestId("widget-tax");
  await expect(tax.getByTestId("kpi-value")).toBeVisible({ timeout: 15000 });
  await expect(tax).toContainText("Estimate, year to date");
  await expect(tax).toContainText("not tax advice");
  const vat = page.getByTestId("widget-vat");
  await expect(vat.getByTestId("kpi-value")).toBeVisible();
  await expect(vat).toContainText("Current period");
});

test("no sideways scroll at 375 px", async ({ page, account, gotoReady }) => {
  await setUp(page, account);
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoReady("/dashboard");
  await expect(page.getByTestId("widget-revenue")).toBeVisible({
    timeout: 15000,
  });
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("Ask about this puts the question in the chat input and sends nothing", async ({
  page,
  account,
  gotoReady,
}) => {
  await setUp(page, account);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/ai/chat")) sent.push(r.url());
  });
  await gotoReady("/dashboard");
  await page
    .getByTestId("widget-unpaid")
    .getByRole("button", { name: "Ask about this" })
    .click();
  const input = page.getByPlaceholder(/Ask about revenue/);
  await expect(input).toHaveValue(/unpaid/i, { timeout: 15000 });

  await expect(input).toBeFocused();
  expect(sent).toEqual([]);

  // Nothing is sent until the user sends it.
  await page.getByRole("button", { name: "Send message" }).click();
  await expect.poll(() => sent.length).toBe(1);
});
