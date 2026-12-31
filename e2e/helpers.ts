import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { goReady } from "./fixtures";

/**
 * Run tag source for seeded row numbers (see seed.ts). Specs get their users
 * from the `account` fixture in ./fixtures, never from this one.
 *
 * `email` uses `OPENTAB_E2E_RUN_ID`, which Playwright's config generates once
 * per invocation. A local fallback UUID is used if it is unset.
 */
const RUN_ID = process.env.OPENTAB_E2E_RUN_ID ?? randomUUID().slice(0, 8);
export const TEST_USER = {
  name: "E2E Test User",
  email: `e2e-${RUN_ID}@opentab.dev`,
  password: "E2eTestPass123!",
};

/** Today (YYYY-MM-DD) for the accounts in ./fixtures, which are Greek: the app dates their records in Athens time. */
export const businessToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Athens" }).format();

/**
 * POST to a Better Auth endpoint, waiting out its built-in rate limit.
 * The production build throttles sign-in/sign-up (about 3 calls per 10 s per
 * IP), and the suite signs in once per spec file from one IP, so a 429 is
 * expected under load. Honour `x-retry-after` and retry.
 *
 * Better Auth validates the `Origin` header whenever the request carries a
 * cookie. Right after sign-up the session cookie is already stored, so the
 * next sign-in POST got a 403 without it. Always send the app origin.
 */
export async function postAuth(
  page: Page,
  path: string,
  data: Record<string, string>,
) {
  // Mirrors `baseURL` in playwright.config.ts.
  const origin = new URL(process.env.E2E_BASE_URL || "http://localhost:3000")
    .origin;
  const options = { data, headers: { origin } };
  let response = await page.request.post(path, options);
  for (let attempt = 0; attempt < 4 && response.status() === 429; attempt++) {
    const waitS = Number(response.headers()["x-retry-after"]) || 10;
    await page.waitForTimeout((waitS + 1) * 1000);
    response = await page.request.post(path, options);
  }
  return response;
}

/**
 * Open a Radix `Select` (shadcn) via its trigger and pick an option.
 * The trigger is a `role="combobox"` button; the options render in a
 * portal as `role="option"`. Native `<select>` helpers do not work here.
 */
export async function chooseSelectOption(
  page: Page,
  trigger: Locator,
  optionName: string | RegExp,
): Promise<void> {
  await trigger.click();
  await page
    .getByRole("option", {
      name: optionName,
      exact: typeof optionName === "string",
    })
    .first()
    .click();
}

/**
 * Create a contact through `/contacts/new`. The form defaults to
 * type=client / classification=business, so only a non-default type needs
 * a click. Type and classification are Radix Selects with hidden inputs.
 */
export async function createContact(
  page: Page,
  opts: {
    company: string;
    email?: string;
    vatNumber?: string;
    type?: "client" | "supplier" | "both";
  },
): Promise<void> {
  await goReady(page, "/contacts/new");
  const form = page.locator("form");
  await expect(form.locator('input[name="company"]')).toBeVisible();
  if (opts.type && opts.type !== "client") {
    const label = { supplier: "Supplier", both: "Both" }[opts.type];
    await chooseSelectOption(page, form.getByRole("combobox").first(), label);
  }
  await form.locator('input[name="company"]').fill(opts.company);
  if (opts.email) await form.locator('input[name="email"]').fill(opts.email);
  if (opts.vatNumber) {
    await form.locator('input[name="vatNumber"]').fill(opts.vatNumber);
  }
  await page.getByRole("button", { name: "Add Contact", exact: true }).click();
  await page.waitForURL("**/contacts", { timeout: 15000 });
}

/** Pick a client on `/invoices/new` (Radix Select, placeholder "Select a client"). */
export async function pickClient(page: Page, name: string): Promise<void> {
  await chooseSelectOption(
    page,
    page.getByRole("combobox").filter({ hasText: "Select a client" }),
    name,
  );
}

/** Type into the supplier free-text combobox on `/expenses/new` and pick the match. */
export async function pickSupplier(page: Page, name: string): Promise<void> {
  await page.getByPlaceholder("Select or type a supplier").fill(name);
  await page.getByRole("option").filter({ hasText: name }).first().click();
}

/** Fill the most recently added line-item row (after clicking "Add item"). */
export async function fillLineItem(
  page: Page,
  item: { name: string; qty: string; price: string },
): Promise<void> {
  // Invoice, quote, expense and credit-note forms share one line editor.
  await page.getByPlaceholder("Item", { exact: true }).last().fill(item.name);
  await page.getByLabel("Qty", { exact: true }).last().fill(item.qty);
  await page.getByLabel("Unit price", { exact: true }).last().fill(item.price);
}

/** Pick the first category in the expense form's category Combobox (required field). */
export async function pickFirstCategory(page: Page): Promise<void> {
  await page
    .locator('button[aria-haspopup="listbox"]')
    .filter({ hasText: /select.*categor/i })
    .first()
    .click();
  await page.getByRole("option").first().click();
}

/** A 1x1 PNG, small enough to upload as a receipt. */
export const RECEIPT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=",
  "base64",
);

/**
 * Make the receipt upload on /expenses/new return `data` as its extraction,
 * so no AI provider is called. The real upload still runs (attachment
 * metadata stays real); only `"extractedData":null` is swapped. The e2e
 * stack has no AI key, which is why the real response carries `null`.
 */
export async function mockReceiptExtraction(
  page: Page,
  data: Record<string, unknown>,
  options: { delayMs?: number; creditNote?: boolean } = {},
): Promise<void> {
  const handler = async (route: Route) => {
    const request = route.request();
    if (
      request.method() !== "POST" ||
      !request.headers()["next-action"] ||
      !request.headers()["content-type"]?.startsWith("multipart/form-data")
    ) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const body = await response.text();
    expect(body, "receipt upload should return an empty extraction").toContain(
      '"extractedData":null',
    );
    expect(body).toContain(`"fileSize":${RECEIPT_PNG.length}`);
    if (options.delayMs)
      await new Promise((r) => setTimeout(r, options.delayMs));
    const headers = response.headers();
    delete headers["content-length"];
    delete headers["content-encoding"];
    await route.fulfill({
      response,
      headers,
      body: body.replace(
        '"extractedData":null',
        `"extractedData":${JSON.stringify(data)}` +
          (options.creditNote ? `,"creditNote":true` : ""),
      ),
    });
  };
  // The supplier credit form is the same page with a query.
  await page.route((url) => url.pathname === "/expenses/new", handler);
}

// The chat needs the assistant switched on and a key stored for the org. The
// model comes from AI_MODEL_CHAT and the answers from the scripted mock, so
// the key is never sent anywhere.
export async function saveDummyAiKey(page: Page) {
  await goReady(page, "/settings/integrations/ai");
  // "Enable AI assistant". The settings layout renders the form twice (desktop
  // and mobile), so an id matches two elements; a role skips the hidden copy.
  await page.getByRole("checkbox").first().check();
  await page.getByLabel("API key").fill("e2e-dummy");
  await page.getByRole("button", { name: "Save AI settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
}

/**
 * Fails when the page scrolls sideways at the current viewport. Pass locators
 * (money cells, table cells) to also require their boxes to sit inside the
 * viewport width.
 */
export async function expectNoHorizontalOverflow(
  page: Page,
  ...clipChecks: Locator[]
) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `page is ${scrollWidth}px wide in a ${innerWidth}px viewport`,
  ).toBeLessThanOrEqual(innerWidth);
  for (const locator of clipChecks) {
    for (const el of await locator.all()) {
      const box = await el.boundingBox();
      if (!box) continue;
      expect(
        box.x,
        "element starts left of the viewport",
      ).toBeGreaterThanOrEqual(0);
      expect(
        box.x + box.width,
        "element ends right of the viewport",
      ).toBeLessThanOrEqual(innerWidth);
    }
  }
}
