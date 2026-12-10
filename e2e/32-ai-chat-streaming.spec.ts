// AI chat: streamed replies, stream errors and the approve/reject card for
// write tools. The server answers from a scripted mock model
// (OPENTAB_E2E_MOCK_MODEL=1, set in playwright.config.ts and e2e.yml); the
// marker in the prompt picks the script. No real model key is involved: the
// spec saves a dummy key for its own organisation on the AI settings page.
import type { Page } from "@playwright/test";
import { test, expect, goReady } from "./fixtures";

const SLOW_TEXT = "alpha bravo charlie delta echo foxtrot golf hotel";
const DEFAULT_TEXT = "Hello from the mock model.";
const EXPENSE_DESCRIPTION = "E2E mock expense";

async function openChat(page: Page) {
  await page.getByRole("button", { name: "Open AI assistant" }).click();
  await expect(page.getByPlaceholder(/Ask about revenue/)).toBeVisible();
}

async function send(page: Page, text: string) {
  await page.getByPlaceholder(/Ask about revenue/).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

const assistantBubbles = (page: Page) =>
  page.getByTestId("ai-assistant-message");

// Draft expenses the mock tool created, as listed on /expenses.
async function countMockExpenses(page: Page): Promise<number> {
  await goReady(page, "/expenses");
  await page.getByPlaceholder(/Search/i).fill(EXPENSE_DESCRIPTION);
  return page
    .locator(":is(tbody tr, .md\\:hidden a[href^='/expenses/']):visible")
    .count();
}

test.describe("AI chat streaming", () => {
  // The chat needs the assistant switched on and a key stored for the org. Each
  // test has a new org, so each one saves its own (the settings page hydrates
  // late, so the step repeats until the save shows).
  test.beforeEach(async ({ page, account, gotoReady }) => {
    void account;
    await gotoReady("/settings/integrations/ai");
    await expect(async () => {
      await page.getByRole("checkbox").first().check();
      await page.getByLabel("API key").fill("e2e-dummy");
      await page.getByRole("button", { name: "Save AI settings" }).click();
      await expect(page.getByText("Settings saved.")).toBeVisible({
        timeout: 3_000,
      });
    }).toPass();
    await gotoReady("/dashboard");
  });

  test("assistant text grows before the response ends", async ({ page }) => {
    await openChat(page);
    await send(page, "[e2e:slow] stream please");

    const bubble = assistantBubbles(page).last();
    const length = async () => ((await bubble.textContent()) ?? "").length;

    await expect.poll(length).toBeGreaterThan(0);
    const first = await length();
    expect(first).toBeLessThan(SLOW_TEXT.length);

    await expect.poll(length).toBeGreaterThan(first);
    const second = await length();
    expect(second).toBeLessThan(SLOW_TEXT.length);

    await expect(bubble).toHaveText(SLOW_TEXT);
  });

  test("two turns render and a stream error shows a fallback", async ({
    page,
  }) => {
    await openChat(page);

    await send(page, "first question");
    await expect(assistantBubbles(page)).toHaveCount(1);
    await expect(assistantBubbles(page).nth(0)).toHaveText(DEFAULT_TEXT);

    await send(page, "second question");
    await expect(assistantBubbles(page)).toHaveCount(2);
    await expect(assistantBubbles(page).nth(1)).toHaveText(DEFAULT_TEXT);

    await send(page, "[e2e:error] fail please");
    await expect(
      page.getByText("The assistant could not finish this answer. Try again."),
    ).toBeVisible();
    const input = page.getByPlaceholder(/Ask about revenue/);
    await expect(input).toBeEnabled();

    await send(page, "recover");
    await expect(assistantBubbles(page).last()).toHaveText(DEFAULT_TEXT);
  });

  test("reject creates no draft expense, approve creates exactly one", async ({
    page,
  }) => {
    const listPage = await page.context().newPage();
    const before = await countMockExpenses(listPage);

    await openChat(page);

    await send(page, "[e2e:expense] add an expense");
    await expect(page.getByText("Confirmation required")).toBeVisible();
    await expect(page.getByText("Create draft expense")).toBeVisible();
    await page.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByText(/You rejected this action/)).toBeVisible();
    await expect(page.getByText("Done.")).toBeVisible();
    expect(await countMockExpenses(listPage)).toBe(before);

    await send(page, "[e2e:expense] add it again");
    await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Draft created.")).toBeVisible();
    expect(await countMockExpenses(listPage)).toBe(before + 1);
    await listPage.close();
  });
});
