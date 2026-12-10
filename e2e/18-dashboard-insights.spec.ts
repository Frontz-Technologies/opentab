import type { Page } from "@playwright/test";
import { test, expect, signUp, goReady, waitForHydration } from "./fixtures";
import { seedSentInvoices } from "./mydata-sync-rows";

// Regression guard for the dashboard insight icon serialization.
// InsightCard.icon is a `LucideIcon` (a function reference); the
// dashboard insights pipeline runs in a Server Component and ships
// its output to <DashboardClient> ("use client"), so passing function
// references would trip the React Server Components serializer:
//   "Only plain objects can be passed to Client Components from Server
//    Components."
// The failure only fires at request time, so unit tests don't catch
// it. This spec navigates to /dashboard, asserts no RSC serialization
// errors land in the console, and confirms each insight card produced
// by the server renders with a non-empty <svg> child.
test.describe.configure({ mode: "serial" });

test.describe("Dashboard insights — RSC regression guard", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    const account = await signUp(page);
    // One overdue invoice, so the overdue insight card is always produced.
    await seedSentInvoices(account.email, [
      {
        number: "E2E-INSIGHT-1",
        issueDate: "2026-01-10",
        total: "100.00",
        origin: "opentab",
      },
    ]);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test("dashboard renders without RSC serialization errors", async () => {
    await goReady(page, "/dashboard");
    await page.waitForLoadState("networkidle");
    // The Next.js error boundary fallback would render an "Application
    // error" surface if the RSC payload deserialization failed.
    await expect(page.locator("body")).not.toContainText(
      /Application error|Only plain objects can be passed/i,
    );
  });

  test("insight cards render with valid lucide icons", async () => {
    await goReady(page, "/dashboard");
    await page.waitForLoadState("networkidle");

    const cards = page.locator("[data-testid='insight-card']");
    await expect(cards.first()).toBeVisible();
    const count = await cards.count();
    for (let i = 0; i < count; i++) {
      const card = cards.nth(i);
      await expect(card.locator("svg").first()).toBeVisible();
      // An icon name the lookup does not know renders a placeholder svg.
      await expect(card.locator("[data-icon-missing]")).toHaveCount(0);
    }
  });

  test("no console errors mention RSC serialization", async () => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.reload();
    await waitForHydration(page);
    await page.waitForLoadState("networkidle");

    const rscErrors = errors.filter((e) =>
      /Only plain objects|cannot be passed to Client Components|Functions cannot be passed/.test(
        e,
      ),
    );
    expect(rscErrors).toEqual([]);
  });
});
