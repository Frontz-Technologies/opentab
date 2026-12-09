// Dashboard widgets from the tool catalogue: revenue year to date and unpaid
// invoices, and "Ask about this" opening the chat with a question that is not
// sent. The server answers from a scripted mock model, so no key is real.
import { expect, test, type Page } from "@playwright/test";
import {
  createContact,
  fillLineItem,
  pickClient,
  registerTestUser,
  saveDummyAiKey,
} from "./helpers";

const CLIENT = "Widget Client";
let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page);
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
  await expect(unpaid.getByTestId("kpi-value")).toContainText("200");
  // No sideways scrolling, also at 375 px.
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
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

  // A second widget replaces what is in the box.
  await input.fill("something I typed");
  await page.keyboard.press("Escape");
  await page
    .getByTestId("widget-revenue")
    .getByRole("button", { name: "Ask about this" })
    .click();
  await expect(input).toHaveValue(/revenue this year/i);
  expect(sent).toEqual([]);
});
