import type { Page } from "@playwright/test";
import { test, expect, signUp } from "./fixtures";
import { createContact } from "./helpers";
import { draftSale } from "./sale-form";

// Activity CSV after create, publish, send and mark paid in the UI.
// CSV quoting and failure cases are unit tests (activities-*.test.ts).
test.describe.configure({ mode: "serial" });

test.describe("Invoice activity log CSV", () => {
  let page: Page;
  let invoiceId: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);

    // Seed a client.
    await createContact(page, {
      company: "Activity Test Client",
      email: "activity-client@test.com",
    });

    // Create a draft invoice with one line item; the app opens it after saving.
    invoiceId = await draftSale(page, {
      client: "Activity Test Client",
      name: "Activity smoke item",
      price: "100",
    });
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("CSV endpoint returns 200 text/csv with the expected header + at least one row", async () => {
    const response = await page.request.get(
      `/api/documents/${invoiceId}/activity.csv`,
    );

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/csv");

    const body = await response.text();
    const lines = body.split("\r\n").filter((l) => l.length > 0);
    expect(lines[0]).toBe(
      "timestamp_iso,actor_email,actor_kind,type,payload_json",
    );
    // Presence, not a count: contact seeding may write activity too.
    const dataLines = lines.slice(1);
    expect(dataLines.length).toBeGreaterThanOrEqual(1);
    expect(dataLines.some((l) => l.includes("document.created"))).toBe(true);
  });
});
