// AI chat with the tool catalogue: a read tool runs for real on the e2e
// database; the scripted model (OPENTAB_E2E_MOCK_MODEL=1) picks the tool from
// a marker in the prompt and quotes its headline number.
import type { BrowserContext, Page } from "@playwright/test";
import { test, expect, signUp, goReady, reloadHydrated } from "./fixtures";
import {
  chooseSelectOption,
  createContact,
  fillLineItem,
  pickClient,
  pickFirstCategory,
  pickSupplier,
  saveDummyAiKey,
} from "./helpers";

const CLIENT = "Chat Cards Client";
const SUPPLIER = "Chat Cards Supplier";

// One large published invoice dated today, so the clients and unpaid cards
// have a row.
async function seedInvoice(page: Page) {
  await goReady(page, "/invoices");
  await createContact(page, { company: CLIENT });
  await goReady(page, "/invoices/new");
  await pickClient(page, CLIENT);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Consulting", qty: "1", price: "1000000" });
  await page.getByRole("button", { name: /^Publish$/ }).click();
  await page.waitForURL("**/invoices", { timeout: 15000 });
}

// One categorised expense, so the breakdown card has a row on a phone.
async function seedExpense(page: Page) {
  await goReady(page, "/expenses");
  await createContact(page, { company: SUPPLIER, type: "supplier" });
  await goReady(page, "/expenses/new");
  await pickSupplier(page, SUPPLIER);
  await pickFirstCategory(page);
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await fillLineItem(page, { name: "Office", qty: "1", price: "1000000" });
  await page.getByRole("button", { name: /Save/i }).click();
  await page.waitForURL("**/expenses", { timeout: 15000 });
}

// Sets a Greek country, VAT registered and a freelancer profile so the VAT
// and tax cards show figures.
async function seedCountry(page: Page) {
  await goReady(page, "/settings/organisation");
  const entityType = page.locator('[data-testid="entity-type"]:visible');
  if ((await entityType.count()) === 0) {
    // A tax number sets the country, which unlocks the tax profile fields.
    const taxId = page.locator('input[name="taxId"]:visible');
    await taxId.fill("EL123456789");
    await taxId.blur();
    await page
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    await expect(page.getByText("Changes saved successfully")).toBeVisible();
    await reloadHydrated(page);
  }
  await chooseSelectOption(
    page,
    page
      .getByRole("combobox")
      .filter({ hasText: /Detect automatically|VAT registered/ }),
    "VAT registered, I reclaim VAT on purchases",
  );
  await chooseSelectOption(page, entityType, "Freelancer (sole trader)");
  await chooseSelectOption(
    page,
    page.locator('[data-testid="efka-category"]:visible'),
    /^Category 3:/,
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
}

type Cookies = Awaited<ReturnType<BrowserContext["cookies"]>>;

async function openChat(page: Page) {
  await page.getByRole("button", { name: "Open AI assistant" }).click();
  await expect(page.getByPlaceholder(/Ask about revenue/)).toBeVisible();
}

async function send(page: Page, text: string) {
  await page.getByPlaceholder(/Ask about revenue/).fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

// The chat allows 20 requests a minute per organisation and 5 more in any 10
// seconds, so a spec that sends many turns spreads them over several
// organisations, at most four turns each. Every run (and every CI repeat)
// signs up its own users.
function describeWithOrg(name: string, tests: () => void) {
  test.describe(name, () => {
    let session: Cookies = [];

    test.beforeAll(async ({ browser }) => {
      const page = await browser.newPage();
      try {
        await signUp(page);
        await saveDummyAiKey(page);
        await seedInvoice(page);
        await seedExpense(page);
        await seedCountry(page);
        session = await page.context().cookies();
      } finally {
        await page.close();
      }
    });

    test.beforeEach(async ({ page, gotoReady }) => {
      await page.context().addCookies(session);
      await gotoReady("/dashboard");
    });

    tests();
  });
}

describeWithOrg("AI chat tool results: revenue", () => {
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
    await expect(bubble).not.toContainText(
      /get_revenue_summary|revenue summary/i,
    );
    await expect(bubble.locator("pre")).toHaveCount(0);
  });

  test("every card fits a phone screen", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    await openChat(page);
    const cases = [
      ["get_revenue_summary", "Revenue"],
      ["list_top_clients", "Top clients"],
      ["list_unpaid_invoices", "Unpaid invoices"],
    ] as const;
    for (const [tool, title] of cases) {
      await send(page, `[e2e:tool:${tool}] show me`);
      const card = page
        .getByTestId("ai-assistant-message")
        .last()
        .getByTestId("tool-card");
      await expect(card).toContainText(title);
      const box = await card.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(375);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
    }
  });
});

describeWithOrg("AI chat tool results: clients, unpaid and expenses", () => {
  test("the clients card lists the seeded client as a row", async ({
    page,
  }) => {
    await openChat(page);
    await send(page, "[e2e:tool:list_top_clients] who pays me?");

    const card = page
      .getByTestId("ai-assistant-message")
      .last()
      .getByTestId("tool-card");
    await expect(card).toContainText("Top clients");
    await expect(card.getByTestId("tool-bar-rows")).toContainText(CLIENT);
  });

  test("the unpaid card shows rows and links to the invoice", async ({
    page,
  }) => {
    await openChat(page);
    await send(page, "[e2e:tool:list_unpaid_invoices] who owes me?");

    const card = page
      .getByTestId("ai-assistant-message")
      .last()
      .getByTestId("tool-card");
    await expect(card).toContainText("Unpaid invoices");
    await expect(card.getByTestId("tool-bar-rows")).toBeVisible();
    await expect(card.locator("a[href^='/invoices/']").first()).toBeVisible();
  });

  for (const [tool, title] of [
    ["get_expense_breakdown", "Expenses by category"],
    ["list_expense_exceptions", "Expenses to check"],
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
      if (tool === "get_expense_breakdown") {
        await expect(card.getByTestId("tool-bar-rows")).toBeVisible();
      }
      if (tool === "get_vat_position") {
        await expect(card).toContainText("VAT on sales");
        await expect(card).not.toContainText("not VAT registered");
        await expect(card).toContainText("has not ended yet");
        await expect(card).toContainText("carried forward");
      }
      if (tool === "get_tax_set_aside") {
        // The amounts depend on the tax profile and the date, so only what
        // holds for every organisation is asserted here.
        await expect(card).toContainText("Profit this year so far");
        await expect(card).toContainText("not tax advice");
      }
      const box = await card.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(375);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
    });
  }
});

describeWithOrg("AI chat tool results: VAT, sync, documents, tax", () => {
  for (const [tool, title] of [
    ["get_vat_position", "VAT position"],
    ["get_sync_status", "Connector sync"],
    ["search_documents", "Documents found"],
    ["get_tax_set_aside", "Tax set-aside estimate"],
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
      if (tool === "get_expense_breakdown") {
        await expect(card.getByTestId("tool-bar-rows")).toBeVisible();
      }
      if (tool === "get_vat_position") {
        await expect(card).toContainText("VAT on sales");
        await expect(card).not.toContainText("not VAT registered");
        await expect(card).toContainText("has not ended yet");
        await expect(card).toContainText("carried forward");
      }
      if (tool === "get_tax_set_aside") {
        // The amounts depend on the tax profile and the date, so only what
        // holds for every organisation is asserted here.
        await expect(card).toContainText("Profit this year so far");
        await expect(card).toContainText("not tax advice");
      }
      const box = await card.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(375);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
    });
  }
});

describeWithOrg("AI chat tool results: desktop width and failure", () => {
  // The chat panel is narrow even on a wide screen: a figure and its "rough
  // estimate" tag must each stay on one line there, never split mid-number.
  for (const tool of ["get_vat_position", "get_tax_set_aside"]) {
    test(`${tool} keeps every figure on one line at desktop width`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await openChat(page);
      await send(page, `[e2e:tool:${tool}] x`);

      const card = page
        .getByTestId("ai-assistant-message")
        .last()
        .getByTestId("tool-card");
      await expect(card).toContainText("Source:");
      const lines = await card.locator("dd span").evaluateAll((els) =>
        els.map((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        }),
      );
      expect(lines.length).toBeGreaterThan(0);
      for (const n of lines) expect(n).toBe(1);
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
      /get_revenue_summary|revenue summary|invalid_input|never|period/i,
    );
  });
});
