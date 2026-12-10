import {
  expect,
  test as base,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { randomInt, randomUUID } from "node:crypto";

/**
 * Fixtures for specs. Import `test` and `expect` from here, not from
 * `@playwright/test` (lint enforces it for new specs).
 *
 * - `account`: a new user and organisation for every test, so a retry or a
 *   repeat never meets the rows of an earlier attempt. The page is signed in.
 * - `gotoReady` / `reloadReady`: load a page and wait until React has hydrated
 *   it, so a fill or click right after is not lost.
 * - `makeAccount`: a second user in a separate browser context.
 */
export { expect };

export type Account = { name: string; email: string; password: string };

const PASSWORD = "E2eTestPass123!";

// Mirrors `baseURL` in playwright.config.ts. Better Auth rejects a request
// that carries a cookie but no Origin header.
function appOrigin(): string {
  return new URL(process.env.E2E_BASE_URL || "http://localhost:3000").origin;
}

// Each test account signs up from its own address. The app only reads the header
// when TRUSTED_PROXIES lists the connecting address (set in playwright.config.ts
// and e2e.yml); otherwise all sign-ups share one bucket and get a 429.
export function testAddress(): string {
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
    data: account,
    headers: { origin: appOrigin(), "x-forwarded-for": testAddress() },
  });
  if (!response.ok()) {
    throw new Error(`Test account sign-up failed: ${response.status()}`);
  }
  return account;
}

/** Resolves once the root layout has hydrated (it sets data-hydrated on <html>). */
export async function waitForHydration(page: Page): Promise<void> {
  await expect(page.locator("html[data-hydrated='true']")).toBeAttached();
}

/**
 * `page.goto` that waits for hydration when the answer is a page. For specs
 * that keep one page across tests (serial groups) and so cannot use the
 * `gotoReady` fixture. Returns the response, like `page.goto`.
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

type Fixtures = {
  account: Account;
  gotoReady: (path: string) => Promise<void>;
  reloadReady: () => Promise<void>;
  makeAccount: () => Promise<{ account: Account; page: Page }>;
};

export const test = base.extend<Fixtures>({
  // Every test's browser contexts send their own client address (unless a
  // context sets its own extraHTTPHeaders, which replaces this map), so the
  // per-address limits on sign-in and change-password never carry over from
  // another test or an earlier repeat.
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
    await use(async () => {
      await page.reload();
      await waitForHydration(page);
    });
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
