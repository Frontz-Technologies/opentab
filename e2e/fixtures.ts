import {
  expect,
  test as base,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { randomInt, randomUUID } from "node:crypto";
import { controlsHydrated } from "./hydration";

/**
 * Specs import `test` and `expect` from here (lint). `account` is a new signed-in user per test,
 * `gotoReady` / `reloadReady` wait for hydration, `makeAccount` is a second user.
 */
export { expect };

export type Account = { name: string; email: string; password: string };

const PASSWORD = "E2eTestPass123!";

// Mirrors `baseURL` in playwright.config.ts. Better Auth rejects a request
// that carries a cookie but no Origin header.
function appOrigin(): string {
  return new URL(process.env.E2E_BASE_URL || "http://localhost:3000").origin;
}

// Each test account signs up from its own address, read only for TRUSTED_PROXIES (set in
// playwright.config.ts and e2e.yml); else all share one bucket and get 429.
function testAddress(): string {
  return `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
}

/**
 * Signs up a fresh user through the API. Sign-up creates the organisation and
 * signs the user in, and the page's cookie jar keeps the session.
 */
export async function signUp(page: Page): Promise<Account> {
  const id = randomUUID();
  const account: Account = {
    name: `E2E ${id.slice(0, 8)}`,
    email: `e2e-${id}@example.test`,
    password: PASSWORD,
  };
  const response = await page.request.post("/api/auth/sign-up/email", {
    data: {
      ...account,
      country: "GR",
      currency: "EUR",
      timeZone: "Europe/Athens",
    },
    headers: { origin: appOrigin(), "x-forwarded-for": testAddress() },
  });
  if (!response.ok()) {
    throw new Error(`Test account sign-up failed: ${response.status()}`);
  }
  return account;
}

/**
 * Waits for data-hydrated on <html> and for every control: a `loading.tsx` or Suspense
 * boundary hydrates after the root (see ./hydration).
 */
async function waitForHydration(page: Page): Promise<void> {
  await expect(page.locator("html[data-hydrated='true']")).toBeAttached();
  await page.waitForFunction(controlsHydrated, undefined, {
    timeout: 20_000,
  });
}

/** `page.reload` that waits for hydration. For specs that keep one page. */
export async function reloadHydrated(page: Page): Promise<void> {
  await page.reload();
  await waitForHydration(page);
}

/**
 * `page.goto` plus hydration wait, for specs that share a page and cannot use `gotoReady`.
 * Keep `waitUntil` at `load`: ./hydration needs the streamed HTML.
 */
export async function goReady(
  page: Page,
  path: string,
  options?: Parameters<Page["goto"]>[1],
) {
  const response = await page.goto(path, options);
  if (
    response?.ok() &&
    response.headers()["content-type"]?.includes("text/html")
  ) {
    await waitForHydration(page);
  }
  return response;
}

/** For a page with `script-src 'none'` (the share link): nothing hydrates, `goReady` would hang. */
export async function gotoNoScript(page: Page, path: string) {
  return page.goto(path);
}

type Fixtures = {
  account: Account;
  gotoReady: (path: string) => Promise<void>;
  reloadReady: () => Promise<void>;
  makeAccount: () => Promise<{ account: Account; page: Page }>;
};

export const test = base.extend<Fixtures>({
  // Each context sends its own address (unless it sets extraHTTPHeaders), so per-address
  // sign-in and password limits never carry over between tests.
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use) => {
    await use({ ...extraHTTPHeaders, "x-forwarded-for": testAddress() });
  },

  account: async ({ page }, use) => {
    await use(await signUp(page));
  },

  gotoReady: async ({ page }, use) => {
    await use(async (path) => {
      await goReady(page, path);
    });
  },

  reloadReady: async ({ page }, use) => {
    await use(() => reloadHydrated(page));
  },

  makeAccount: async ({ browser, baseURL }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({ baseURL });
      contexts.push(context);
      const page = await context.newPage();
      return { account: await signUp(page), page };
    });
    for (const context of contexts) await context.close();
  },
});
