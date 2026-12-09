import { expect, test, type Locator, type Page } from "@playwright/test";
import { registerTestUser, TEST_USER } from "./helpers";
import { countsRow, seedMydataStatus } from "./mydata-sync-rows";

// The sync state is seeded and no button is pressed, so no job is queued and
// nothing calls AADE. The spec has its own user because the organisation is
// switched to Greece.
const USER = {
  ...TEST_USER,
  name: "E2E Sync Status",
  email: `e2e-sync-${process.env.OPENTAB_E2E_RUN_ID ?? "local"}@opentab.dev`,
};

// The settings layout renders the page twice (desktop and mobile, one hidden).
const shown = (l: Locator) => l.filter({ visible: true });

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser, baseURL }, testInfo) => {
  page = await browser.newPage({
    baseURL,
    viewport: testInfo.project.use.viewport,
  });
  await registerTestUser(page, USER);
});

test.afterAll(async () => {
  await page.close();
});

const section = () => shown(page.getByTestId("sync-status"));

test("an organisation without credentials has no sync section", async () => {
  await seedMydataStatus(USER.email, {
    credential: false,
    environment: "production",
    lastError: null,
    received: null,
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(shown(page.getByText("Not Connected")).first()).toBeVisible();
  await expect(section()).toHaveCount(0);
});

test("a connected organisation that never synced says so, with the default start date", async () => {
  await seedMydataStatus(USER.email, {
    neverSynced: true,
    environment: "production",
    lastError: null,
    received: null,
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(shown(page.getByTestId("sync-headline"))).toHaveText(
    "Never synced. The first run is queued.",
  );
  await expect(section()).toContainText("on or after Jan 1,");
  await expect(section().getByRole("alert")).toHaveCount(0);
});

test("shows the last run in words and what is waiting", async () => {
  await seedMydataStatus(USER.email, {
    environment: "production",
    lastError: null,
    received: countsRow(),
    unmatchedDocuments: 2,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(shown(page.getByTestId("sync-headline"))).toHaveText(
    /Last synced \d+ minutes? ago/,
  );
  const purchases = shown(page.getByTestId("sync-received"));
  await expect(purchases).toContainText("12 new expenses");
  await expect(purchases).toContainText("3 matched to ones you already had");
  await expect(purchases).toContainText("2 need your attention");
  await expect(purchases).toContainText("2 documents stored since connecting");
  await expect(shown(page.getByTestId("sync-transmitted"))).toHaveCount(0);
  await expect(shown(page.getByTestId("sync-waiting"))).toContainText(
    "2 documents need your decision",
  );
  await expect(section()).not.toContainText("Test mode: OpenTab only counts");
});

test("a replay point changes the headline, which is back to normal once it is cleared", async () => {
  await seedMydataStatus(USER.email, {
    environment: "production",
    lastError: null,
    received: countsRow(),
    replayFrom: "400000000000099",
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(shown(page.getByTestId("sync-headline"))).toHaveText(
    /Last synced .*\. Some documents could not be read\. Press Sync now to try again\./,
  );
  await seedMydataStatus(USER.email, {
    environment: "production",
    lastError: null,
    received: countsRow(),
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(shown(page.getByTestId("sync-headline"))).toHaveText(
    /^Last synced \d+ minutes? ago$/,
  );
});

test("sandbox shows the banner and what would be imported", async () => {
  await seedMydataStatus(USER.email, {
    environment: "sandbox",
    lastError: null,
    received: countsRow({ created: 0, linked: 0, wouldCreate: 5 }),
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(section()).toContainText("Test mode: OpenTab only counts");
  await expect(shown(page.getByTestId("sync-received"))).toContainText(
    "5 expenses would be added",
  );
  await expect(shown(page.getByTestId("sync-waiting"))).toContainText(
    "Nothing is waiting.",
  );
});

test("a stored error shows plain words and no raw code", async () => {
  await seedMydataStatus(USER.email, {
    environment: "production",
    lastError: "auth:101",
    received: countsRow(),
    unmatchedDocuments: 0,
  });
  await page.goto("/settings/integrations/mydata");
  await expect(shown(page.getByTestId("sync-headline"))).toHaveText(
    "Sync stopped",
  );
  const alert = section().getByRole("alert");
  await expect(alert).toContainText("AADE did not accept your user ID or key");
  await expect(alert).toContainText("AADE error numbers: 101");
  await expect(section()).not.toContainText("auth:");
});
