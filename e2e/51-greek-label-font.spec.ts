import { test, expect, type Page, type CDPSession } from "@playwright/test";
import { registerTestUser, loginTestUser } from "./helpers";

// CDP is chromium only.
test.describe.configure({ mode: "serial" });
test.skip(
  ({ browserName }) => browserName !== "chromium",
  "Needs the Chrome DevTools Protocol",
);

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:3000";
const GREEK = "Επισκόπηση Τιμολόγια";
const LATIN = "Overview Invoices 0123456789";

// The classes the app puts on labels, badges, table headers, titles and money.
const SAMPLES = [
  { id: "label", cls: "font-label" },
  { id: "badge", cls: "status-badge" },
  { id: "header", cls: "font-label uppercase" },
  { id: "title", cls: "font-heading" },
  { id: "mono", cls: "font-mono" },
] as const;

async function setLocale(page: Page, locale: string) {
  await page
    .context()
    .addCookies([{ name: "locale", value: locale, url: BASE_URL }]);
}

/** Adds one sample node per class, so the check does not depend on data. */
async function addSamples(page: Page, text: string) {
  await page.evaluate(
    ({ samples, text }) => {
      document.getElementById("font-samples")?.remove();
      const box = document.createElement("div");
      box.id = "font-samples";
      for (const s of samples) {
        const el = document.createElement("p");
        el.id = `sample-${s.id}`;
        el.className = s.cls;
        el.textContent = text;
        box.appendChild(el);
      }
      document.body.appendChild(box);
    },
    { samples: [...SAMPLES], text },
  );
}

/** Names of the fonts the browser really drew for a node. */
async function drawnFonts(
  cdp: CDPSession,
  page: Page,
  selector: string,
): Promise<string[]> {
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector,
  });
  const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
  return fonts.map((f) => f.familyName);
}

async function openCdp(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  return cdp;
}

test.describe("Label fonts draw Greek with Inter", () => {
  test.beforeAll(async ({ browser }) => {
    const page = await browser.newPage();
    try {
      await registerTestUser(page);
    } finally {
      await page.close();
    }
  });

  test.beforeEach(async ({ page }) => {
    await loginTestUser(page);
  });

  test("Greek letters use Inter, whatever the class", async ({ page }) => {
    await setLocale(page, "el");
    await page.goto("/dashboard");
    await addSamples(page, GREEK);
    const cdp = await openCdp(page);
    for (const s of SAMPLES) {
      const fonts = await drawnFonts(cdp, page, `#sample-${s.id}`);
      expect(fonts.join(", "), `${s.cls} in Greek`).toMatch(/Inter/);
      expect(fonts.join(", "), `${s.cls} in Greek`).not.toMatch(
        /Arial|Times|Liberation|DejaVu/i,
      );
    }
  });

  test("Latin letters and digits keep their own font", async ({ page }) => {
    await setLocale(page, "en");
    await page.goto("/dashboard");
    await addSamples(page, LATIN);
    const cdp = await openCdp(page);
    const expected: Record<string, RegExp> = {
      label: /Space Grotesk/,
      badge: /Space Grotesk/,
      header: /Space Grotesk/,
      title: /Geist/,
      mono: /JetBrains Mono/,
    };
    for (const s of SAMPLES) {
      const fonts = await drawnFonts(cdp, page, `#sample-${s.id}`);
      expect(fonts.join(", "), `${s.cls} in English`).toMatch(expected[s.id]);
    }
  });

  test("the label stack has no Fallback face before Inter", async ({
    page,
  }) => {
    // CI has no Arial, so the drawn font alone would pass there with the bug.
    await setLocale(page, "el");
    await page.goto("/dashboard");
    await addSamples(page, GREEK);
    for (const s of SAMPLES) {
      const families = await page.evaluate(
        (id) =>
          getComputedStyle(document.getElementById(`sample-${id}`)!)
            .fontFamily.split(",")
            .map((f) => f.trim()),
        s.id,
      );
      const inter = families.findIndex(
        (f) => /Inter/.test(f) && !/Fallback/.test(f),
      );
      expect(inter, `${s.cls}: ${families.join(", ")}`).toBeGreaterThan(0);
      expect(
        families.slice(0, inter).filter((f) => /Fallback/.test(f)),
        `${s.cls}: ${families.join(", ")}`,
      ).toEqual([]);
    }
  });

  test("the phone menu labels use Inter in Greek", async ({ page }) => {
    await setLocale(page, "el");
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dashboard");
    const label = page.locator("nav .font-label").first();
    await expect(label).toBeVisible();
    await label.evaluate((el) => el.setAttribute("id", "menu-label"));
    const cdp = await openCdp(page);
    const fonts = await drawnFonts(cdp, page, "#menu-label");
    expect(fonts.join(", ")).toMatch(/Inter/);
  });

  test("no sideways scroll in Greek at 320 px", async ({ page }) => {
    await setLocale(page, "el");
    await page.setViewportSize({ width: 320, height: 640 });
    for (const path of ["/dashboard", "/invoices"]) {
      await page.goto(path);
      await expect(page.locator("main")).toBeVisible();
      const { scrollWidth, clientWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(scrollWidth, `${path} scrollWidth`).toBeLessThanOrEqual(
        clientWidth + 1,
      );
    }
  });

  test("the status badge still has the label font", async ({ page }) => {
    await setLocale(page, "en");
    await page.goto("/dashboard");
    await addSamples(page, LATIN);
    const family = await page.evaluate(
      () =>
        getComputedStyle(document.getElementById("sample-badge")!).fontFamily,
    );
    expect(family).toMatch(/Space_Grotesk|Space Grotesk/);
  });
});
