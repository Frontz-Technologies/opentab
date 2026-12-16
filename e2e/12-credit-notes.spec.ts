import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady } from "./fixtures";
import { createContact, pickClient, fillLineItem } from "./helpers";
import { seedSentCreditNote } from "./credit-rows";

// Happy-path coverage for credit notes.
//
// Flow:
//   1. Seed a client + an invoice that the credit note will reference.
//   2. From the invoice detail page, click "Issue Credit Note" — this
//      navigates to /credit-notes/new pre-filled with invoiceId.
//   3. Add a line, save → credit note appears in the list as DRAFT.
//   4. Open detail, Publish → status flips, number is assigned.
//   5. Send → status flips again.
//   6. Hit the activity CSV endpoint and confirm the lifecycle rows
//      were written.
test.describe.configure({ mode: "serial" });

test.describe("Credit notes happy path", () => {
  let page: Page;
  let invoiceId: string;
  let creditNoteId: string;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    await signUp(page);

    await createContact(page, {
      company: "Credit Note Client",
      email: "cn-client@test.com",
    });

    await goReady(page, "/invoices/new");
    await pickClient(page, "Credit Note Client");
    await page.getByRole("button", { name: "Add item" }).click();
    await fillLineItem(page, {
      name: "Original line item",
      qty: "1",
      price: "500",
    });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    await page.waitForURL("**/invoices", { timeout: 15000 });

    await page.getByText("Credit Note Client").first().click();
    await page.waitForURL(/\/invoices\/[a-z0-9-]+/i, { timeout: 10000 });
    const match = page.url().match(/\/invoices\/([a-z0-9-]+)/i);
    if (!match)
      throw new Error(`could not extract invoice id from ${page.url()}`);
    invoiceId = match[1];

    // Move the invoice to SENT so the "Issue Credit Note" button shows.
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /^Publish$/i }).click();
    // Each step waits for the button the previous one reveals, so a click that
    // did nothing shows up here and not as a missing button later.
    const send = page.getByRole("button", { name: /^Send Invoice$/i });
    await expect(send).toBeVisible();
    page.once("dialog", (d) => d.accept());
    await send.click();
    await expect(
      page.getByRole("button", { name: /Issue Credit Note/i }),
    ).toBeVisible();
  });

  test.afterAll(async () => {
    if (page) await page.close();
  });

  test("Issue Credit Note button navigates to /credit-notes/new with invoiceId pre-filled", async () => {
    await goReady(page, `/invoices/${invoiceId}`);
    await page.getByRole("button", { name: /Issue Credit Note/i }).click();
    await page.waitForURL(
      new RegExp(`/credit-notes/new\\?invoiceId=${invoiceId}`),
      { timeout: 10000 },
    );
    expect(page.url()).toContain(`invoiceId=${invoiceId}`);
  });

  test("creates a draft credit note with a single line", async () => {
    await goReady(page, `/credit-notes/new?invoiceId=${invoiceId}`);
    // The credit-note form starts with one empty line item.
    await fillLineItem(page, { name: "Refunded line", qty: "1", price: "100" });
    await page.getByRole("button", { name: /Save|Draft/i }).click();
    // Saving redirects straight to the new credit note's detail page.
    // Exclude /credit-notes/new, which also matches a bare id pattern.
    await page.waitForURL(/\/credit-notes\/(?!new)[a-z0-9-]+/i, {
      timeout: 15000,
    });
    const match = page.url().match(/\/credit-notes\/(?!new)([a-z0-9-]+)/i);
    if (!match)
      throw new Error(`could not extract credit-note id from ${page.url()}`);
    creditNoteId = match[1];

    await expect(
      page.getByRole("heading", { name: /Draft Credit Note/i }),
    ).toBeVisible();
  });

  test("publish flips status and assigns CN-NNNN number", async () => {
    await goReady(page, `/credit-notes/${creditNoteId}`);
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /^Publish$/i }).click();
    await page.waitForLoadState("networkidle");
    await expect(page.locator("h1")).toContainText(/CN-\d{4}/);
  });

  test("send flips status to SENT", async () => {
    await goReady(page, `/credit-notes/${creditNoteId}`);
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /^Send$/i }).click();
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/Sent/i).first()).toBeVisible();
  });

  test("activity CSV endpoint returns the lifecycle rows", async () => {
    const response = await page.request.get(
      `/api/credit-notes/${creditNoteId}/activity.csv`,
    );
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/csv");
    const body = await response.text();
    const lines = body.split("\r\n").filter((l) => l.length > 0);
    expect(lines[0]).toBe(
      "timestamp_iso,actor_email,actor_kind,type,payload_json",
    );
    const dataLines = lines.slice(1);
    expect(dataLines.some((l) => l.includes("credit_note.created"))).toBe(true);
    expect(dataLines.some((l) => l.includes("credit_note.published"))).toBe(
      true,
    );
    expect(dataLines.some((l) => l.includes("credit_note.sent"))).toBe(true);
  });

  test("PDF endpoint returns 200 application/pdf", async () => {
    const response = await page.request.get(
      `/api/credit-notes/${creditNoteId}/pdf`,
    );
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/pdf");
  });

  test("invoice screen lists the credit note with credited and open amounts", async () => {
    await goReady(page, `/invoices/${invoiceId}`);
    const section = page.getByRole("region", { name: "Credit notes" });
    await expect(section).toBeVisible();
    await expect(section.getByRole("link", { name: /CN-\d{4}/ })).toBeVisible();
    await expect(section.getByText("Sent", { exact: true })).toBeVisible();
    await expect(section.getByText("Credited")).toBeVisible();
    await expect(section.getByText("Open balance")).toBeVisible();
    // The open balance is below the invoice total once the credit counts.
    const dd = (label: string) =>
      section.getByText(label).locator("xpath=following-sibling::dd");
    expect(await dd("Open balance").innerText()).not.toBe(
      await dd("Invoice total").innerText(),
    );
    await expect(section.getByRole("alert")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Issue Credit Note/i }),
    ).toBeVisible();
  });

  test("credit note amount is inside the viewport on a phone", async () => {
    await page.setViewportSize({ width: 375, height: 800 });
    try {
      await goReady(page, `/invoices/${invoiceId}`);
      const row = page
        .getByRole("region", { name: "Credit notes" })
        .getByRole("row")
        .filter({ hasText: /CN-\d{4}/ });
      const amount = row.getByRole("cell").last();
      await expect(amount).toBeVisible();
      const box = await amount.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test("over-credited invoice shows a warning and no way to credit more", async () => {
    await seedSentCreditNote(invoiceId, "9999.00", "E2E-OVER-1");
    await goReady(page, `/invoices/${invoiceId}`);
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /more than the invoice total/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Issue Credit Note/i }),
    ).toHaveCount(0);
  });

  test("paid invoice with credit shows the net amount", async () => {
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /^Mark as Paid$/i }).click();
    await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
    const section = page.getByRole("region", { name: "Credit notes" });
    await expect(section.getByText("Net amount")).toBeVisible();
    await expect(
      section.getByText("Open balance").locator("xpath=following-sibling::dd"),
    ).toHaveText(/0[.,]00/);
    await expect(section.getByText("Credited")).toBeVisible();
  });
});
