// AI chat with the tool catalogue: a read tool runs for real on the e2e
// database; the scripted model (OPENTAB_E2E_MOCK_MODEL=1) picks the tool from
// a marker in the prompt and quotes its headline number.
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { ensureLoggedIn, loginTestUser, registerTestUser } from "./helpers";

type Cookies = Awaited<ReturnType<BrowserContext["cookies"]>>;

async function openChat(page: Page) {
  await page.getByRole("button", { name: "Open AI assistant" }).click();
  await expect(page.getByPlaceholder(/Ask about revenue/)).toBeVisible();
}

async function send(page: Page, text: string) {
  await page.getByPlaceholder(/Ask about revenue/).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

test.describe("AI chat tool results", () => {
  let session: Cookies = [];

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
    session = await page.context().cookies();
    await page.close();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().addCookies(session);
    await ensureLoggedIn(page);
  });

  test("a catalogue tool runs and the answer quotes its number", async ({
    page,
  }) => {
    await openChat(page);
    await send(page, "[e2e:tool:get_revenue_summary] how much did I invoice?");

    const bubble = page.getByTestId("ai-assistant-message").last();
    await expect(bubble).toContainText(/Total: \d/);
    const card = bubble.getByTestId("tool-card");
    await expect(card).toContainText("Revenue");
    await expect(card).toContainText("Source:");
    await expect(card.getByTestId("tool-bar-chart")).toBeVisible();
    // The axis is drawn, not only the wrapper.
    await expect(
      card.locator(".recharts-xAxis .recharts-cartesian-axis-tick").first(),
    ).toBeVisible();
    await expect(bubble).not.toContainText("get_revenue_summary");
    await expect(bubble.locator("pre")).toHaveCount(0);
  });

  test("the card fits a phone screen", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    await openChat(page);
    await send(page, "[e2e:tool:list_top_clients] who pays me?");

    const card = page
      .getByTestId("ai-assistant-message")
      .last()
      .getByTestId("tool-card");
    await expect(card).toContainText("Top clients");
    // A client name is drawn as an axis label inside the chart.
    await expect(
      card
        .getByTestId("tool-bar-chart")
        .locator(".recharts-yAxis .recharts-cartesian-axis-tick")
        .first(),
    ).toBeVisible();
    const box = await card.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  });

  test("an unpaid-invoices card shows", async ({ page }) => {
    await openChat(page);
    await send(page, "[e2e:tool:list_unpaid_invoices] who owes me?");

    const card = page
      .getByTestId("ai-assistant-message")
      .last()
      .getByTestId("tool-card");
    await expect(card).toContainText("Unpaid invoices");
  });

  for (const [tool, title] of [
    ["get_expense_breakdown", "Expenses by category"],
    ["get_vat_position", "VAT position"],
    ["get_sync_status", "Connector sync"],
  ]) {
    test(`${tool} shows a card that fits a phone screen`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 700 });
      await openChat(page);
      await send(page, `[e2e:tool:${tool}] show me`);

      const bubble = page.getByTestId("ai-assistant-message").last();
      const card = bubble.getByTestId("tool-card");
      await expect(card).toContainText(title);
      await expect(card).toContainText("Source:");
      await expect(bubble).not.toContainText(tool);
      const box = await card.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    });
  }

  test("a failing tool shows one neutral line and no error text", async ({
    page,
  }) => {
    await openChat(page);
    await send(page, "[e2e:tool-fail] break it");

    const bubble = page.getByTestId("ai-assistant-message").last();
    await expect(bubble).toContainText("The data could not be loaded.");
    await expect(bubble).toContainText("This action failed.");
    await expect(bubble).not.toContainText(
      /get_revenue_summary|invalid_input|never|period/i,
    );
  });
});
