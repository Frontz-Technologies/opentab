// With no AI key the assistant panel shows a setup card instead of a question
// box. After the owner saves a key in the settings, the question box is back
// without a page reload. The model is the scripted mock (see 32-ai-chat).
import { test, expect } from "./fixtures";

test.describe("AI setup card", () => {
  test("shows the card, then the question box after a key is saved, with no reload", async ({
    page,
    account,
    gotoReady,
  }) => {
    void account;
    await gotoReady("/dashboard");

    await page.getByRole("button", { name: "Open AI assistant" }).click();
    await expect(page.getByText("Set up the AI assistant")).toBeVisible();
    await expect(page.getByPlaceholder(/Ask about revenue/)).toHaveCount(0);

    // Client-side navigation only: a reload would hide a stale layout.
    await page.getByRole("link", { name: "Open AI settings" }).click();
    await expect(page).toHaveURL(/\/settings\/integrations\/ai/);
    await page.keyboard.press("Escape");

    await page.getByRole("checkbox").first().check();
    await page.getByLabel("API key").fill("e2e-dummy");
    await page.getByRole("button", { name: "Save AI settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();

    await page.getByRole("button", { name: "Open AI assistant" }).click();
    await expect(page.getByPlaceholder(/Ask about revenue/)).toBeVisible();
    await page.getByPlaceholder(/Ask about revenue/).fill("hello");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByTestId("ai-assistant-message").last()).toHaveText(
      "Hello from the mock model.",
    );
  });
});
