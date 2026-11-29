// Issue #103: the mobile bottom nav must read as a separate surface,
// keep exactly 4 primary items plus More, and never cover page content
// or the AI assistant button. CI runs desktop chromium only, so the spec
// sets its own phone viewport.
import { test, expect, type Locator } from "@playwright/test";
import { ensureLoggedIn, loginTestUser, registerTestUser } from "./helpers";

type Box = { x: number; y: number; width: number; height: number };

async function box(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  if (!b) throw new Error("element not visible");
  return b;
}

function intersects(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

test.describe("Mobile bottom nav", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // Make the shared test user exist even when this spec runs on its own.
  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
    await page.close();
  });

  test("has four primary links plus More, and Products lives in More", async ({
    page,
  }) => {
    await ensureLoggedIn(page);
    const nav = page.locator("nav.fixed.bottom-0");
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

  test("items are at least 44px and do not overlap at 360px", async ({
    page,
  }) => {
    await ensureLoggedIn(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.reload();
    const nav = page.locator("nav.fixed.bottom-0");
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

  test("last content clears the nav and the AI button at scroll end", async ({
    page,
  }) => {
    await ensureLoggedIn(page);
    await page.goto("/invoices/new");
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await page.waitForTimeout(300);
    const navBox = await box(page.locator("nav.fixed.bottom-0"));
    const aiBox = await box(
      page.getByRole("button", { name: "Open AI assistant" }),
    );
    const contentBox = await box(page.locator("main button:visible").last());
    expect(contentBox.y + contentBox.height).toBeLessThanOrEqual(navBox.y - 16);
    expect(aiBox.y + aiBox.height).toBeLessThanOrEqual(navBox.y);
    expect(intersects(contentBox, aiBox)).toBe(false);
  });

  test("nav is a glass surface", async ({ page }) => {
    await ensureLoggedIn(page);
    const styles = await page.locator("nav.fixed.bottom-0").evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        backdropFilter:
          s.backdropFilter ||
          s.getPropertyValue("-webkit-backdrop-filter") ||
          "",
        backgroundColor: s.backgroundColor,
        borderTopWidth: s.borderTopWidth,
      };
    });
    expect(styles.backdropFilter).toContain("blur(24px)");
    expect(styles.backgroundColor).toMatch(/rgba|\//);
    expect(styles.borderTopWidth).not.toBe("0px");
  });

  test("viewport allows content under the iOS home indicator", async ({
    page,
  }) => {
    await ensureLoggedIn(page);
    const content = await page
      .locator('meta[name="viewport"]')
      .getAttribute("content");
    expect(content).toContain("viewport-fit=cover");
  });
});
