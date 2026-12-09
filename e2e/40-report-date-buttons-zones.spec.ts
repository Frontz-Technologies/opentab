import { expect, test } from "@playwright/test";
import { registerTestUser } from "./helpers";

// The date buttons ask the server for the period, so the browser's own time
// zone must not change which days they pick.
const ZONES = ["Europe/Athens", "Pacific/Auckland", "America/Los_Angeles"];
// Every button gives a different range than the one before it, and than both
// default ranges, so the test can wait for the text to change each time.
const BUTTONS = ["This Year", "This Month", "This Quarter", "Last year"];
const PAGES = ["/reports/pnl", "/reports/vat"];

for (const path of PAGES) {
  test(`${path} date buttons give the same days in every browser time zone`, async ({
    browser,
    baseURL,
  }) => {
    const seen: Record<string, string[]> = {};
    for (const timezoneId of ZONES) {
      const context = await browser.newContext({ baseURL, timezoneId });
      const page = await context.newPage();
      try {
        await registerTestUser(page);
        await page.goto(path);
        const picker = page.getByRole("button", { name: "Date range" });
        await expect(picker).toBeVisible();
        const ranges: string[] = [];
        for (const name of BUTTONS) {
          const before = await picker.innerText();
          await page.getByRole("button", { name, exact: true }).click();
          await expect(picker).not.toHaveText(before);
          ranges.push(await picker.innerText());
        }
        seen[timezoneId] = ranges;
      } finally {
        await context.close();
      }
    }
    const [first, ...rest] = ZONES.map((z) => seen[z]);
    for (const other of rest) expect(other).toEqual(first);
  });
}
