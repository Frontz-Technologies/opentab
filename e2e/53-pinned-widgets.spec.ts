// Dashboard widgets from the tool catalogue: revenue year to date and unpaid
// invoices, and "Ask about this" opening the chat with a question that is not
// sent. The server answers from a scripted mock model, so no key is real.
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  createContact,
  fillLineItem,
  pickClient,
  registerTestUser,
  saveDummyAiKey,
  TEST_USER,
} from "./helpers";

const CLIENT = "Widget Client";
// Own user and organisation: other specs leave invoices on the shared one.
const newUser = () => ({
  ...TEST_USER,
  name: "E2E Widgets",
  email: `e2e-widgets-${process.env.OPENTAB_E2E_RUN_ID ?? "local"}-${randomUUID().slice(0, 8)}@opentab.dev`,
});

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page, newUser());
  await saveDummyAiKey(page);
  await createContact(page, { company: CLIENT });
  await page.goto("/invoices/new");
  await pickClient(page, CLIENT);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Consulting", qty: "1", price: "200" });
  await page.getByRole("button", { name: /^Publish$/ }).click();
  await page.waitForURL("**/invoices", { timeout: 15000 });
});

test.afterAll(async () => {
  await page.close();
});

test("the dashboard shows the revenue and unpaid widgets with their basis", async () => {
  await page.goto("/dashboard");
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

test("no sideways scroll at 375 px", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/dashboard");
  await expect(page.getByTestId("widget-revenue")).toBeVisible({
    timeout: 15000,
  });
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("Ask about this puts the question in the chat input and sends nothing", async () => {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/ai/chat")) sent.push(r.url());
  });
  await page.goto("/dashboard");
  await page
    .getByTestId("widget-unpaid")
    .getByRole("button", { name: "Ask about this" })
    .click();
  const input = page.getByPlaceholder(/Ask about revenue/);
  await expect(input).toHaveValue(/unpaid/i, { timeout: 15000 });

  expect(sent).toEqual([]);

  // Nothing is sent until the user sends it.
  await page.getByRole("button", { name: "Send message" }).click();
  await expect.poll(() => sent.length).toBe(1);
});
