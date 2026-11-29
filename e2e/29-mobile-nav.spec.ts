// Mobile bottom nav: a glass surface with four primary links plus More, and
// pages that clear both the nav and the AI button at the end of the scroll.
// CI runs desktop chromium only, so each test sets a phone viewport itself.
import {
  test,
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { ensureLoggedIn, loginTestUser, registerTestUser } from "./helpers";

type Box = { x: number; y: number; width: number; height: number };
type Cookies = Awaited<ReturnType<BrowserContext["cookies"]>>;

const PHONES = [
  { width: 390, height: 844 },
  { width: 375, height: 812 },
];
const PAGES = [
  "/dashboard",
  "/invoices",
  "/contacts",
  "/expenses",
  "/invoices/new",
  "/expenses/new",
];

// The bottom nav is the only navigation landmark with a More button.
const mobileNav = (page: Page) =>
  page
    .getByRole("navigation")
    .filter({ has: page.getByRole("button", { name: /more/i }) });

async function box(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  if (!b) throw new Error("element has no bounding box (hidden or detached)");
  return b;
}

// Alpha of a computed CSS colour: rgba(), rgb() or any "... / a)" form.
function alphaOf(color: string): number {
  const rgba = color.match(
    /rgba\(\s*[\d.]+,\s*[\d.]+,\s*[\d.]+,\s*([\d.]+)\s*\)/,
  );
  if (rgba) return parseFloat(rgba[1]);
  const slash = color.match(/\/\s*([\d.]+)(%)?\s*\)/);
  if (slash) {
    const v = parseFloat(slash[1]);
    return slash[2] ? v / 100 : v;
  }
  if (/^rgb\(/.test(color)) return 1;
  throw new Error(`unrecognised colour format: ${color}`);
}

test.describe("Mobile bottom nav", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // Sign in once and reuse the session: many short tests would otherwise hit
  // the auth rate limit (about 3 sign-ins per 10 s).
  let session: Cookies = [];

  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
    session = await page.context().cookies();
    await page.close();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().addCookies(session);
    await ensureLoggedIn(page);
  });

  test("has four primary links plus More, and Products lives in More", async ({
    page,
  }) => {
    const nav = mobileNav(page);
    const links = nav.getByRole("link");
    await expect(links).toHaveCount(4);
    const names = await links.evaluateAll((els) =>
      els.map((el) => el.textContent?.trim().toLowerCase()),
    );
    expect(names).toEqual(["dashboard", "invoices", "expenses", "contacts"]);

    await nav.getByRole("button", { name: /more/i }).click();
    const products = page.getByRole("link", { name: /products/i });
    await expect(products).toBeVisible();
    await products.click();
    await expect(page).toHaveURL(/\/products/);
  });

  test("nav items are at least 44px and 8px apart at 360px width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.reload();
    const nav = mobileNav(page);
    const items = [
      ...(await nav.getByRole("link").all()),
      nav.getByRole("button", { name: /more/i }),
    ];
    const boxes = await Promise.all(items.map((el) => box(el)));
    for (const b of boxes) {
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.width).toBeGreaterThanOrEqual(44);
    }
    const sorted = [...boxes].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i++) {
      // 0.5px tolerance for subpixel layout
      expect(sorted[i].x).toBeGreaterThanOrEqual(
        sorted[i - 1].x + sorted[i - 1].width + 8 - 0.5,
      );
    }
    for (const el of items) {
      const fits = await el
        .locator("span")
        .last()
        .evaluate((s) => s.scrollWidth <= s.clientWidth + 1);
      expect(fits).toBe(true);
    }
  });

  for (const phone of PHONES) {
    for (const path of PAGES) {
      test(`content on ${path} clears the nav and AI button at ${phone.width}x${phone.height}`, async ({
        page,
      }) => {
        await page.setViewportSize(phone);
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                Math.ceil(window.scrollY + window.innerHeight) >=
                document.documentElement.scrollHeight - 1,
            ),
          )
          .toBe(true);
        // Bottom edge of the lowest visible leaf element in the page content.
        const contentBottom = await page.evaluate(() => {
          const main = document.querySelector("main");
          if (!main) return 0;
          let bottom = 0;
          for (const el of Array.from(main.querySelectorAll("*"))) {
            if (el.children.length > 0) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            if (getComputedStyle(el).visibility === "hidden") continue;
            bottom = Math.max(bottom, r.bottom);
          }
          return bottom;
        });
        const navBox = await box(mobileNav(page));
        const aiBox = await box(
          page.getByRole("button", { name: "Open AI assistant" }),
        );
        expect(contentBottom).toBeLessThanOrEqual(navBox.y - 16);
        expect(aiBox.y + aiBox.height).toBeLessThanOrEqual(navBox.y);
        expect(contentBottom).toBeLessThanOrEqual(aiBox.y);
        // The AI button stays fully on screen and is the topmost element at
        // its centre, so the nav never covers it.
        expect(aiBox.x).toBeGreaterThanOrEqual(0);
        expect(aiBox.y).toBeGreaterThanOrEqual(0);
        expect(aiBox.x + aiBox.width).toBeLessThanOrEqual(phone.width);
        expect(aiBox.y + aiBox.height).toBeLessThanOrEqual(phone.height);
        const onTop = await page
          .getByRole("button", { name: "Open AI assistant" })
          .evaluate((btn) => {
            const r = btn.getBoundingClientRect();
            const hit = document.elementFromPoint(
              r.x + r.width / 2,
              r.y + r.height / 2,
            );
            return hit !== null && btn.contains(hit);
          });
        expect(onTop).toBe(true);
      });
    }
  }

  test("nav is a glass surface", async ({ page }) => {
    const styles = await mobileNav(page).evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        backgroundColor: s.backgroundColor,
        backdropFilter:
          s.backdropFilter ||
          s.getPropertyValue("-webkit-backdrop-filter") ||
          "",
        borderTopColor: s.borderTopColor,
      };
    });
    expect(Math.abs(alphaOf(styles.backgroundColor) - 0.7)).toBeLessThanOrEqual(
      0.02,
    );
    expect(styles.backdropFilter).toContain("blur(24px)");
    expect(Math.abs(alphaOf(styles.borderTopColor) - 0.15)).toBeLessThanOrEqual(
      0.02,
    );
  });

  test("sets viewport-fit=cover so safe-area insets apply on iPhones", async ({
    page,
  }) => {
    const content = await page
      .locator('meta[name="viewport"]')
      .getAttribute("content");
    expect(content).toContain("viewport-fit=cover");
  });

  test("nav is hidden and the AI button uses the desktop offset at 768px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/dashboard");
    await expect(mobileNav(page)).toBeHidden();
    const bottom = await page
      .getByRole("button", { name: "Open AI assistant" })
      .evaluate((el) => getComputedStyle(el).bottom);
    expect(bottom).toBe("24px");
  });
});
