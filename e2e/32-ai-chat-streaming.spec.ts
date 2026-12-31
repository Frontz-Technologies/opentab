// AI chat: streamed replies, stream errors and the cards of a
// proposed expense and a proposed draft invoice. The server answers from a scripted mock model
// (OPENTAB_E2E_MOCK_MODEL=1, set in playwright.config.ts and e2e.yml); the
// marker in the prompt picks the script. No real model key is involved: the
// spec saves a dummy key for its own organisation on the AI settings page.
import type { Page } from "@playwright/test";
import { test, expect, goReady } from "./fixtures";
import { createContact, saveDummyAiKey } from "./helpers";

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

// Expenses the mock tool booked, as listed on /expenses.
async function countMockExpenses(page: Page): Promise<number> {
  await goReady(page, "/expenses");
  await page.getByPlaceholder(/Search/i).fill(EXPENSE_DESCRIPTION);
  return page
    .locator(":is(tbody tr, .md\\:hidden a[href^='/expenses/']):visible")
    .count();
}

test.describe("AI chat streaming", () => {
  // The chat needs the assistant switched on and a key stored for the org.
  test.beforeEach(async ({ page, account, gotoReady }) => {
    void account;
    await saveDummyAiKey(page);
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

  test("reject books no expense, approve books exactly one", async ({
    page,
  }) => {
    const listPage = await page.context().newPage();
    const before = await countMockExpenses(listPage);

    await openChat(page);

    await send(page, "[e2e:expense] add an expense");
    await expect(page.getByText("Book an expense")).toBeVisible();
    await expect(page.getByText("No payment is recorded.")).toBeVisible();
    await page.getByRole("button", { name: "Reject" }).click();
    await page.getByRole("button", { name: "Reject change" }).click();
    await expect(
      page.getByText("You rejected this change. Nothing was saved."),
    ).toBeVisible();
    expect(await countMockExpenses(listPage)).toBe(before);

    await send(page, "[e2e:expense] add it again");
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Approved and saved.")).toBeVisible();
    expect(await countMockExpenses(listPage)).toBe(before + 1);
    await listPage.close();
  });

  test("a draft invoice is saved only after its card was approved", async ({
    page,
  }) => {
    const client = "E2E Chat Client";
    await createContact(page, { company: client });
    const href = await page
      .locator("a[href^='/contacts/']:visible")
      .filter({ hasText: client })
      .first()
      .getAttribute("href");
    const listPage = await page.context().newPage();
    const invoiceRow = listPage
      .locator(":is(tbody tr, .md\\:hidden a[href^='/invoices/']):visible")
      .filter({ hasText: client });

    await openChat(page);
    await send(page, `[e2e:invoice:${href?.split("/").pop()}] bill them`);
    await expect(page.getByText("Create a draft invoice")).toBeVisible();
    await goReady(listPage, "/invoices");
    await expect(invoiceRow).toHaveCount(0);

    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Approved and saved.")).toBeVisible();
    await goReady(listPage, "/invoices");
    await expect(invoiceRow).toHaveCount(1);
    await listPage.close();
  });
});
