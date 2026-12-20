import { expect, test } from "./fixtures";
import { seedMydataStatus } from "./mydata-sync-rows";
import { setTestOrgCountry } from "./seed";

// Nothing here calls AADE: the state is seeded and no button is pressed.

const notConnected = {
  credential: false,
  environment: "production",
  lastError: null,
  received: null,
  unmatchedDocuments: 0,
} as const;

test("a Greek organisation without credentials still sees the Connect myDATA setup step", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedMydataStatus(account.email, notConnected);
  await gotoReady("/dashboard");
  await expect(page.getByText("Connect myDATA").first()).toBeVisible();
});

test("an organisation outside Greece has no myDATA setup step", async ({
  page,
  account,
  gotoReady,
}) => {
  await setTestOrgCountry(account.email, "DE");
  await gotoReady("/dashboard");
  await expect(page.getByText("Connect myDATA")).toHaveCount(0);
});
