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

// The chat needs the assistant switched on and a key stored for the org. Other
// specs change the AI settings (the provider spec clears the key when it
// changes the endpoint), so this spec saves its own dummy key. The scripted
// model never sends it anywhere.
async function saveDummyAiKey(page: Page) {
  await page.goto("/settings/integrations/ai");
  // The settings layout renders the form twice (desktop and mobile), so a role
  // skips the hidden copy.
  await page.getByRole("checkbox").first().check();
  await page.getByLabel("API key").fill("e2e-dummy");
  await page.getByRole("button", { name: "Save AI settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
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
    await saveDummyAiKey(page);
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
    await expect(bubble).toContainText("Data loaded from your books");
    await expect(bubble).not.toContainText("get_revenue_summary");
    await expect(bubble.locator("pre")).toHaveCount(0);
  });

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
