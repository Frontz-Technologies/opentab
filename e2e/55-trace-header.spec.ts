import { test, expect, signUp, goReady } from "./fixtures";
import { createContact } from "./helpers";

// Every response carries x-trace-id, and a trace id sent by the client is
// never echoed back. (The log side is covered by unit tests: Playwright
// cannot read the server's stdout.)
const TRACE_ID = /^[0-9a-f]{32}$/;

test.describe("Trace id header", () => {
  test("a public page and a signed-in page both answer with x-trace-id", async ({
    page,
  }) => {
    const login = await goReady(page, "/login");
    expect(login?.headers()["x-trace-id"]).toMatch(TRACE_ID);

    await signUp(page);
    const dashboard = await goReady(page, "/dashboard");
    expect(dashboard?.headers()["x-trace-id"]).toMatch(TRACE_ID);
  });

  test("every same-origin response during in-app navigation has one", async ({
    page,
  }) => {
    await signUp(page);
    await goReady(page, "/dashboard");

    const missing: string[] = [];
    page.on("response", (res) => {
      const url = new URL(res.url());
      if (url.origin !== new URL(page.url()).origin) return;
      // Left out by the middleware matcher.
      if (/^\/(_next\/(static|image)|favicon)/.test(url.pathname)) return;
      if (!TRACE_ID.test(res.headers()["x-trace-id"] ?? "")) {
        missing.push(`${res.status()} ${url.pathname}`);
      }
    });
    await page
      .locator(`[data-slot="sidebar"]`)
      .getByRole("link", { name: /Contacts/ })
      .click();
    await page.waitForURL("**/contacts");
    await page.waitForLoadState("networkidle");

    expect(missing).toEqual([]);
  });

  test("a server action response has one", async ({ page }) => {
    await signUp(page);
    const actionResponse = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        res.request().headers()["next-action"] !== undefined,
    );
    await createContact(page, { company: `Trace Co ${Date.now()}` });
    const res = await actionResponse;
    expect(res.headers()["x-trace-id"]).toMatch(TRACE_ID);
  });

  test("a trace id sent by the client is replaced", async ({ page }) => {
    const forged = "f".repeat(32);
    const res = await page.request.get("/login", {
      headers: {
        "x-trace-id": forged,
        traceparent: `00-${"e".repeat(32)}-${"d".repeat(16)}-01`,
      },
    });
    const id = res.headers()["x-trace-id"];
    expect(id).toMatch(TRACE_ID);
    expect(id).not.toBe(forged);
    expect(id).not.toBe("e".repeat(32));
  });
});
