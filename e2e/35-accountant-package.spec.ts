import { test, expect, type Page } from "@playwright/test";
import { registerTestUser, loginTestUser, TEST_USER } from "./helpers";
import {
  closeSeed,
  getTestOrg,
  expirePackage,
  movePackageToOrg,
  removeSeeded,
  seedMydataExpenseWithoutPdf,
  seedOtherOrg,
  seedPackage,
} from "./seed";

// Happy path: open the month checklist, build a package and download it.
// Needs the worker running, because the ZIP is built by a background job.
test.describe.configure({ mode: "serial", retries: 1 });

test.describe("Accountant package", () => {
  let page: Page;
  // Rows made straight in the database, removed in afterAll.
  const seeded = {
    packages: [] as string[],
    expenses: [] as string[],
    orgs: [] as string[],
  };

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    try {
      await registerTestUser(page);
    } catch {
      await loginTestUser(page);
    }
  });

  test.afterAll(async () => {
    if (page) await page.close();
    await removeSeeded(seeded);
    await closeSeed();
  });

  test("builds a month package and downloads the ZIP", async () => {
    const period = new Date().toISOString().slice(0, 7);
    await page.goto(`/accountant?period=${period}`);

    await expect(page.getByTestId("accountant-build")).toBeEnabled();
    await page.getByTestId("accountant-build").click();

    const ready = page
      .getByTestId("accountant-builds")
      .locator('li[data-status="ready"]')
      .first();
    await expect(ready).toBeVisible({ timeout: 30_000 });

    // A finished package shows its three labels, each with a value.
    await expect(ready.locator("dt")).toHaveCount(3);
    await expect(ready.locator("dd")).toHaveText([/\d/, /\d/, /\d/]);

    const href = await ready.locator("a").first().getAttribute("href");
    expect(href).toMatch(
      /^\/api\/accountant\/packages\/[0-9a-f-]{36}\/download$/,
    );

    const response = await page.request.get(href!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("application/zip");
  });

  test("shares a package with a link and a password, then stops it", async ({
    browser,
  }) => {
    const period = new Date().toISOString().slice(0, 7);
    await page.goto(`/accountant?period=${period}`);
    const ready = page
      .getByTestId("accountant-builds")
      .locator('li[data-status="ready"]')
      .first();
    await expect(ready).toBeVisible();

    // Create the link. The password is shown once; Done is the only way out.
    await ready.getByTestId("share-open").click();
    await page.getByTestId("share-create").click();
    const linkField = page.getByTestId("share-link");
    await expect(linkField).toBeVisible();
    const link = await linkField.inputValue();
    const password = await page
      .getByTestId("share-password-value")
      .inputValue();
    expect(password).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    const path = new URL(link, "http://localhost").pathname;
    expect(path).toMatch(/^\/share\/package\/[A-Za-z0-9_-]{43}$/);

    // No mail sink in CI: with SMTP unset there is Copy and no Send.
    if (!process.env.EMAIL_SMTP_HOST) {
      await expect(page.getByTestId("share-link-copy")).toBeVisible();
      await expect(page.getByTestId("share-email-send")).toHaveCount(0);
    }

    // A click outside or Escape must not lose the password.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("share-password-value")).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(page.getByTestId("share-password-value")).toBeVisible();
    await page.getByTestId("share-done").click();
    await expect(page.getByTestId("share-done")).toHaveCount(0);

    // A visitor with no session, in a clean context.
    const visitor = await browser.newContext({
      viewport: { width: 375, height: 812 },
      locale: "es-ES",
      extraHTTPHeaders: { "Accept-Language": "es-ES,es;q=0.9" },
    });
    try {
      const guest = await visitor.newPage();
      const first = await guest.goto(path);
      expect(first!.status()).toBe(200);
      const headers = first!.headers();
      expect(headers["referrer-policy"]).toBe("no-referrer");
      expect(headers["cache-control"]).toContain("no-store");
      expect(headers["x-robots-tag"]).toContain("noindex");
      expect(headers["x-frame-options"]).toBe("DENY");
      expect(headers["content-security-policy"]).toContain("script-src 'none'");
      // Spanish by Accept-Language, and no company, month or count yet.
      await expect(guest.locator("[lang=es]").first()).toBeVisible();
      await expect(guest.getByTestId("share-password")).toBeVisible();
      await expect(guest.getByTestId("share-download")).toHaveCount(0);
      expect(await guest.locator("body").innerText()).not.toContain(period);
      const overflow = await guest.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(false);

      // A wrong password, then the right one.
      await guest.getByTestId("share-password").fill("AAAA-AAAA-AAAA-AAAA");
      await guest.getByTestId("share-submit").click();
      await expect(guest.getByTestId("share-error")).toBeVisible();
      await guest.getByTestId("share-password").fill(password);
      await guest.getByTestId("share-submit").click();
      await expect(guest.getByTestId("share-download")).toBeVisible();
      expect(await guest.locator("body").innerText()).toContain(period);

      // The ZIP downloads with the cookie; a context without it gets 401.
      const downloadPromise = guest.waitForEvent("download");
      await guest.getByTestId("share-download").click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe(`opentab-${period}.zip`);

      const stranger = await browser.newContext();
      try {
        const denied = await stranger.request.get(`${path}/download`);
        expect(denied.status()).toBe(401);
        expect(denied.headers()["content-type"]).toContain("text/html");
        expect(denied.headers()["referrer-policy"]).toBe("no-referrer");
      } finally {
        await stranger.close();
      }

      // The owner opening the same link sees the same unlock page.
      // A context from browser.newPage() cannot open pages: clone the session.
      const ownerContext = await browser.newContext({
        storageState: await page.context().storageState(),
      });
      try {
        const ownerView = await ownerContext.newPage();
        await ownerView.goto(path);
        await expect(ownerView.getByTestId("share-password")).toBeVisible();
      } finally {
        await ownerContext.close();
      }

      // Stop sharing: the visitor's next download is gone at once.
      await page.goto(`/accountant?period=${period}`);
      await expect(ready.getByTestId("share-open")).toContainText(
        /\d{2}\/\d{2}\/\d{4}/,
      );
      await ready.getByTestId("share-open").click();
      await page.getByTestId("share-revoke").click();
      await page.getByTestId("share-revoke-confirm").click();
      await expect(ready.getByTestId("share-open")).not.toContainText(
        /\d{2}\/\d{2}\/\d{4}/,
      );
      const gone = await guest.context().request.get(`${path}/download`);
      expect(gone.status()).toBe(410);
      expect(gone.headers()["referrer-policy"]).toBe("no-referrer");
      expect(gone.headers()["content-security-policy"]).toContain(
        "script-src 'none'",
      );

      // The audit list outlives the link: it shows what happened.
      await page.goto(`/accountant?period=${period}`);
      await ready.getByTestId("share-open").click();
      const activity = page.getByTestId("share-activity");
      for (const type of ["created", "opened", "downloaded", "revoked"]) {
        await expect(
          activity.locator(`[data-event="accountant_package.share_${type}"]`),
        ).not.toHaveCount(0);
      }
    } finally {
      await visitor.close();
    }
  });

  test("denies other paths under /share without a session", async ({
    browser,
  }) => {
    const anon = await browser.newContext();
    try {
      for (const denied of [
        "/share/package",
        "/share/packages/x",
        `/share/package/${"A".repeat(43)}/other`,
        "/api/share/package",
      ]) {
        const res = await anon.request.get(denied, { maxRedirects: 0 });
        expect([307, 308]).toContain(res.status());
        expect(res.headers()["location"]).toContain("/login");
      }
      // A well-formed token that does not exist shows the generic form.
      const unknown = await anon.request.get(
        `/share/package/${"A".repeat(43)}`,
      );
      expect(unknown.status()).toBe(200);
    } finally {
      await anon.close();
    }
  });

  test("does not scroll sideways on a phone in Greek and Spanish", async () => {
    const origin = new URL(page.url()).origin;
    const period = new Date().toISOString().slice(0, 7);
    await page.setViewportSize({ width: 375, height: 812 });
    try {
      for (const locale of ["el", "es"]) {
        await page
          .context()
          .addCookies([{ name: "locale", value: locale, url: origin }]);
        await page.goto(`/accountant?period=${period}`);
        // The ready build from the test above has its Download link inside
        // the screen.
        const download = page
          .getByTestId("accountant-builds")
          .locator('li[data-status="ready"]')
          .first()
          .locator("a");
        await expect(download).toBeVisible();
        // Sideways only: the card may sit below the fold, but never off the
        // right edge. Scrolling into view would hide that, so measure first.
        const card = page
          .getByTestId("accountant-builds")
          .locator('li[data-status="ready"]')
          .first();
        for (const button of [download, card.getByTestId("share-open")]) {
          const box = await button.boundingBox();
          expect(box, `locale ${locale}`).not.toBeNull();
          expect(box!.x, `locale ${locale}`).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width, `locale ${locale}`).toBeLessThanOrEqual(
            375,
          );
        }
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        expect(overflow, `locale ${locale}`).toBeLessThanOrEqual(0);
      }
    } finally {
      await page.context().clearCookies({ name: "locale" });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test("answers 404 for an unknown package id", async () => {
    const response = await page.request.get(
      "/api/accountant/packages/00000000-0000-4000-8000-000000000000/download",
    );
    expect(response.status()).toBe(404);
  });

  test("answers 404 for another organisation's package", async () => {
    const owner = await getTestOrg(TEST_USER.email);
    const id = await seedPackage(owner.orgId, owner.userId);
    seeded.packages.push(id);
    const url = `/api/accountant/packages/${id}/download`;

    // The owner downloads the real ZIP while it is active.
    const ok = await page.request.get(url);
    expect(ok.status()).toBe(200);
    expect(ok.headers()["content-type"]).toBe("application/zip");
    expect((await ok.body()).subarray(0, 2).toString()).toBe("PK");

    // The same package, now in another organisation.
    const otherOrg = await seedOtherOrg();
    seeded.orgs.push(otherOrg);
    await movePackageToOrg(id, otherOrg);
    expect((await page.request.get(url)).status()).toBe(404);
  });

  test("shows a package past its end date as expired, with no download or share", async () => {
    const owner = await getTestOrg(TEST_USER.email);
    const id = await seedPackage(owner.orgId, owner.userId);
    seeded.packages.push(id);
    const url = `/api/accountant/packages/${id}/download`;

    // Active: the owner gets the ZIP. Then its end date passes.
    expect((await page.request.get(url)).status()).toBe(200);
    await expirePackage(id);

    const period = new Date().toISOString().slice(0, 7);
    await page.goto(`/accountant?period=${period}`);
    const row = page
      .getByTestId("accountant-builds")
      .locator('li[data-status="expired"]')
      .first();
    await expect(row).toBeVisible();
    await expect(row).toContainText("Expired");
    await expect(
      row.getByRole("button", { name: "Build again" }),
    ).toBeVisible();
    await expect(row.getByRole("link", { name: "Download" })).toHaveCount(0);
    await expect(row.getByTestId("share-open")).toHaveCount(0);

    expect((await page.request.get(url)).status()).toBe(404);
  });

  test("lists a myDATA expense without a PDF in the checklist", async () => {
    const owner = await getTestOrg(TEST_USER.email);
    const expense = await seedMydataExpenseWithoutPdf(owner.orgId);
    seeded.expenses.push(expense.id);

    const period = new Date().toISOString().slice(0, 7);
    await page.goto(`/accountant?period=${period}`);
    await expect(page.getByTestId("accountant-missing")).toContainText(
      expense.supplier,
    );
    // The "leaves the list after a PDF is added" step waits for #470, which
    // adds the screen that attaches a file to an existing expense.
  });

  test("shows the documents scorecard with the month in progress", async () => {
    const owner = await getTestOrg(TEST_USER.email);
    const expense = await seedMydataExpenseWithoutPdf(owner.orgId);
    seeded.expenses.push(expense.id);

    await page.goto("/accountant");
    const card = page.getByTestId("accountant-scorecard");
    await expect(card).toBeVisible();
    await expect(card).toContainText("as of today");
    await expect(card.getByTestId("scorecard-streak")).toBeVisible();
    await expect(card.locator("tbody tr").first()).toContainText(/\d+ of \d+/);
  });

  test("the builds list does not scroll sideways at 768 and 1280 in Greek", async () => {
    const origin = new URL(page.url()).origin;
    const period = new Date().toISOString().slice(0, 7);
    await page
      .context()
      .addCookies([{ name: "locale", value: "el", url: origin }]);
    try {
      for (const width of [768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/accountant?period=${period}`);
        const list = page.getByTestId("accountant-builds");
        await expect(list.locator("li").first()).toBeVisible();
        // The list and every row fit their own box, so nothing is cut off.
        const overflow = await list.evaluate((ul) =>
          [ul, ...Array.from(ul.querySelectorAll("li"))].map(
            (el) => el.scrollWidth - el.clientWidth,
          ),
        );
        expect(Math.max(...overflow), `width ${width}`).toBeLessThanOrEqual(0);
        const pageOverflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        expect(pageOverflow, `width ${width}`).toBeLessThanOrEqual(0);
        // Every state (ready, shared, failed, expired) keeps its buttons and
        // hints inside the row.
        const outside = await list.evaluate((ul) =>
          Array.from(ul.querySelectorAll("li")).flatMap((li) => {
            const row = li.getBoundingClientRect();
            return Array.from(li.querySelectorAll("a, button, p")).filter(
              (el) => el.getBoundingClientRect().right > row.right + 0.5,
            ).length;
          }),
        );
        expect(Math.max(...outside), `width ${width}`).toBe(0);
      }
    } finally {
      await page.context().clearCookies({ name: "locale" });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });
});
