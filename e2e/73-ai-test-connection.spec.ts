// "Test connection" sends one small request per model to the typed address and
// says in words what happened. A local fake provider stands in for a real one
// (the server allows private addresses in e2e, see playwright.config.ts).
import { createServer, type Server } from "node:http";
import { test, expect } from "./fixtures";

const PORT = 45817;
const TYPED_KEY = "e2e-typed-key-4821";

const completion = (message: Record<string, unknown>, reason: string) => ({
  id: "c1",
  object: "chat.completion",
  created: 1,
  model: "fake",
  choices: [{ index: 0, message, finish_reason: reason }],
  usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
});

test.describe("AI test connection", () => {
  let server: Server;
  const seen: { auth?: string; withTools: boolean }[] = [];

  test.beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const withTools = body.includes('"tools"');
        seen.push({ auth: req.headers.authorization, withTools });
        const message = withTools
          ? {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: {
                    name: "record_greeting",
                    arguments: '{"greeting":"hello"}',
                  },
                },
              ],
            }
          : { role: "assistant", content: "hi" };
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify(
            completion(message, withTools ? "tool_calls" : "stop"),
          ),
        );
      });
    });
    await new Promise<void>((ok) => server.listen(PORT, "127.0.0.1", ok));
  });

  test.afterAll(async () => {
    await new Promise((ok) => server.close(ok));
  });

  test("tests the typed key and address, answers per model, stores nothing", async ({
    page,
    account,
    gotoReady,
  }) => {
    void account;
    await page.setViewportSize({ width: 375, height: 812 });
    await gotoReady("/settings/integrations/ai");

    await page.getByRole("combobox", { name: "Provider" }).click();
    await page
      .getByRole("option", { name: "Custom (OpenAI-compatible)" })
      .click();
    await page.getByLabel("Base URL").fill(`http://127.0.0.1:${PORT}/v1`);
    await page.getByLabel("Extraction model").fill("e2e-extract");
    await page.getByLabel("API key").fill(TYPED_KEY);
    await page.getByRole("button", { name: "Test connection" }).click();

    const answer = page.locator("form [role=status][aria-live=polite]");
    await expect(answer).toContainText(
      "Chat model works, including tool calling.",
    );
    await expect(answer).toContainText("Extraction model works.");
    await expect(answer).not.toContainText(TYPED_KEY);
    // Both models are asked together, so the order of arrival is not fixed.
    expect(seen.map((s) => s.withTools).sort()).toEqual([false, true]);
    expect(seen.every((s) => s.auth === `Bearer ${TYPED_KEY}`)).toBe(true);

    // No sideways scroll at 375 px.
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

    // Testing is not saving: after a reload no key is stored.
    await gotoReady("/settings/integrations/ai");
    await expect(page.getByLabel("API key")).toHaveAttribute(
      "placeholder",
      "sk-...",
    );
  });
});
