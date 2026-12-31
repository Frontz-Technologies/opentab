// AI chat threads: a reload restores the conversation (with the card of
// an open proposal), the browser sends only the newest message, and threads can
// be started, switched and deleted. The server answers from the scripted mock
// model (OPENTAB_E2E_MOCK_MODEL=1); the marker in the prompt picks the script.
import type { Page } from "@playwright/test";
import { test, expect, goReady } from "./fixtures";
import { saveDummyAiKey } from "./helpers";

const DEFAULT_TEXT = "Hello from the mock model.";
const EXPENSE_DESCRIPTION = "E2E mock expense";

async function openChat(page: Page) {
  await page.getByRole("button", { name: "Open AI assistant" }).click();
  await expect(page.getByPlaceholder(/Ask about revenue/)).toBeVisible();
}

async function send(page: Page, text: string) {
  const input = page.getByPlaceholder(/Ask about revenue/);
  await expect(input).toBeEnabled();
  await input.fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

const assistantBubbles = (page: Page) =>
  page.getByTestId("ai-assistant-message");

// While a reply streams, the Stop button takes the place of Send. So Send is
// back once the whole reply is in. Call it after the reply has started.
const replyFinished = (page: Page) =>
  expect(page.getByRole("button", { name: "Send message" })).toBeVisible();

// Expenses the mock tool booked, as listed on /expenses.
async function countMockExpenses(page: Page): Promise<number> {
  await goReady(page, "/expenses");
  await page.getByPlaceholder(/Search/i).fill(EXPENSE_DESCRIPTION);
  return page
    .locator(":is(tbody tr, .md\\:hidden a[href^='/expenses/']):visible")
    .count();
}

test.describe("AI chat threads", () => {
  // Makes this test's titles distinct from each other.
  const tag = Date.now().toString(36);

  // The chat needs the assistant switched on and a key stored for the org.
  test.beforeEach(async ({ page, account, gotoReady }) => {
    void account;
    await saveDummyAiKey(page);
    await gotoReady("/dashboard");
  });

  test("a reload restores the conversation", async ({ page, reloadReady }) => {
    await openChat(page);
    await send(page, `restore me ${tag}`);
    await expect(assistantBubbles(page)).toHaveCount(1);
    await replyFinished(page);

    await reloadReady();
    await openChat(page);

    await expect(page.getByText(`restore me ${tag}`)).toBeVisible();
    await expect(assistantBubbles(page)).toHaveCount(1);
    await expect(assistantBubbles(page).first()).toHaveText(DEFAULT_TEXT);
  });

  test("the browser sends the thread id and only the newest message", async ({
    page,
  }) => {
    const bodies: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/ai/chat") && request.method() === "POST")
        bodies.push(request.postDataJSON());
    });

    await openChat(page);
    await send(page, `first ${tag}`);
    await expect(assistantBubbles(page)).toHaveCount(1);
    await send(page, `second ${tag}`);
    await expect(assistantBubbles(page)).toHaveCount(2);

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(Object.keys(body).sort()).toEqual(["id", "message"]);
    }
    expect(bodies[1].id).toBe(bodies[0].id);
    expect(JSON.stringify(bodies[1].message)).toContain(`second ${tag}`);
    expect(JSON.stringify(bodies[1])).not.toContain(`first ${tag}`);
  });

  test("a proposed expense survives a reload and is booked exactly once", async ({
    page,
    reloadReady,
  }) => {
    const listPage = await page.context().newPage();
    const before = await countMockExpenses(listPage);

    await openChat(page);
    await send(page, `[e2e:expense] add an expense ${tag}`);
    await expect(page.getByText("Book an expense")).toBeVisible();
    await replyFinished(page);

    await reloadReady();
    await openChat(page);
    await expect(page.getByText("Book an expense")).toBeVisible();
    expect(await countMockExpenses(listPage)).toBe(before);

    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Approved and saved.")).toBeVisible();
    expect(await countMockExpenses(listPage)).toBe(before + 1);

    // After another reload the card shows the decision and nothing re-runs.
    await reloadReady();
    await openChat(page);
    await expect(page.getByText("Approved and saved.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    expect(await countMockExpenses(listPage)).toBe(before + 1);
    await listPage.close();
  });

  test("start, switch and delete threads", async ({ page }) => {
    await openChat(page);
    await send(page, `thread one ${tag}`);
    await expect(assistantBubbles(page)).toHaveCount(1);

    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page.getByText("Ask a financial question")).toBeVisible();
    await expect(page.getByPlaceholder(/Ask about revenue/)).toBeFocused();
    await send(page, `thread two ${tag}`);
    await expect(assistantBubbles(page)).toHaveCount(1);
    await expect(page.getByText(`thread one ${tag}`)).toHaveCount(0);

    // The history button is disabled while a reply streams; focus() does not wait.
    await expect(
      page.getByRole("button", { name: "Chat history" }),
    ).toBeEnabled();
    // Picked with the keyboard: typing then continues in the message input.
    await page.getByRole("button", { name: "Chat history" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: `thread one ${tag}` }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(`thread one ${tag}`)).toBeVisible();
    await expect(page.getByPlaceholder(/Ask about revenue/)).toBeFocused();
    await expect(page.getByText(`thread two ${tag}`)).toHaveCount(0);

    // Deleting the open thread starts a fresh one and drops it from the list.
    // Done with the keyboard: focus then lands in the message input.
    await page.getByRole("button", { name: "Delete chat" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    // The dialog moves focus to one of its own buttons when it opens. Wait for
    // that, or it can take the focus back after we set it.
    await expect(dialog.locator(":focus")).toHaveCount(1);
    const confirm = dialog.getByRole("button", { name: "Delete chat" });
    await confirm.focus();
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Ask a financial question")).toBeVisible();
    await expect(page.getByPlaceholder(/Ask about revenue/)).toBeFocused();

    await page.getByRole("button", { name: "Chat history" }).click();
    await expect(
      page.getByRole("menuitem", { name: `thread two ${tag}` }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: `thread one ${tag}` }),
    ).toHaveCount(0);
  });
  test("on a phone a long thread keeps the header and input on screen", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await openChat(page);
    const longWord = `w${"x".repeat(120)}${tag}`;
    await send(page, `${longWord} ${tag}`);
    for (let i = 0; i < 1; i++) {
      await send(page, `${"phone message ".repeat(80)}${i} ${tag}`);
      await expect(assistantBubbles(page)).toHaveCount(i + 2);
    }

    const dialog = page.getByRole("dialog");
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(700);
    await expect(
      page.getByRole("button", { name: "Chat history" }),
    ).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "New chat" }),
    ).toBeInViewport();
    await expect(page.getByPlaceholder(/Ask about revenue/)).toBeInViewport();

    // A wide code block scrolls on its own and does not widen the messages.
    await send(page, `[e2e:code] show code ${tag}`);
    await expect(page.getByText("wide-code-").first()).toBeVisible();
    await replyFinished(page);
    const area = page.getByTestId("ai-assistant-message").last().locator("..");
    const widened = await area.evaluate(
      (el) => el.scrollWidth - el.clientWidth,
    );
    expect(widened).toBeLessThanOrEqual(0);

    // A table scrolls inside its own box, keeps words whole, and no cell
    // grows past its maximum width.
    await send(page, `[e2e:tables] show tables ${tag}`);
    const boxOverflow: number[] = [];
    for (const index of [0, 1]) {
      const table = page.getByRole("table").nth(index);
      await expect(table).toBeVisible();
      await expect(table.getByRole("cell", { name: "Overdue" })).toBeVisible();
      await replyFinished(page);
      // Measured in one step: the markdown is drawn again whenever the chat
      // changes, so a table found earlier can be gone by the time it is read.
      const metrics = await page.evaluate((index) => {
        const el = document.querySelectorAll("table")[index];
        const box = el.parentElement!;
        const cells = Array.from(el.querySelectorAll("td, th"));
        const word = el.querySelector("td")!;
        return {
          boxOverflow: box.scrollWidth - box.clientWidth,
          pageOverflow:
            document.documentElement.scrollWidth - window.innerWidth,
          widest: Math.max(
            ...cells.map((c) => c.getBoundingClientRect().width),
          ),
          wordHeight: word.getBoundingClientRect().height,
        };
      }, index);
      expect(metrics.pageOverflow).toBeLessThanOrEqual(0);
      expect(metrics.widest).toBeLessThanOrEqual(260);
      // "Overdue" stays on one line, so its cell is one line tall.
      expect(metrics.wordHeight).toBeLessThan(40);
      boxOverflow.push(metrics.boxOverflow);
      const area = page
        .getByTestId("ai-assistant-message")
        .last()
        .locator("..");
      expect(
        await area.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(0);
    }
    // The nine columns do not fit: that table scrolls inside its box.
    expect(boxOverflow[1]).toBeGreaterThan(0);

    // A long word wraps inside its bubble.
    const bubble = page.getByText(longWord).first();
    const overflow = await bubble.evaluate(
      (el) => el.scrollWidth - el.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
