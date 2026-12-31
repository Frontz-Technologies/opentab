import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { createContact } from "./helpers";
import { seedEmailProposal, storedEmail } from "./proposal-rows";

// The approvals page. No app can write yet, so this spec starts from stored
// proposals. A suggestion of an app cannot be approved before apps may write,
// so approving is covered with a chat proposal opened by id.

const APP = "https://e2e-approvals.example.test/client.json";

test("a proposed e-mail change shows its name and values, and approving saves it", async ({
  page,
  account,
  gotoReady,
}) => {
  await createContact(page, {
    company: "Card Client",
    email: "old-card@example.test",
  });
  const id = await seedEmailProposal(account.email, "Card Client", {
    before: "old-card@example.test",
    after: "new-card@example.test",
  });

  await gotoReady(`/approvals?id=${id}`);
  const card = page.getByRole("group", { name: /Change contact/ });
  await expect(card.getByText("Card Client")).toBeVisible();
  await expect(card.getByText("old-card@example.test")).toBeVisible();
  await expect(card.getByText("new-card@example.test")).toBeVisible();

  // Approve is off for a moment, then on; nothing focuses it.
  const approve = card.getByRole("button", { name: "Approve" });
  await expect(approve).toBeVisible();
  await expect(approve).not.toBeFocused();
  await expect(approve).toBeEnabled();
  await approve.click();

  await expect(card.getByText("Approved and saved.")).toBeVisible();
  await expect(card.getByRole("button")).toHaveCount(0);

  // The approval changed the stored record, not only the card.
  expect(await storedEmail(account.email, "Card Client")).toBe(
    "new-card@example.test",
  );
  await gotoReady(`/approvals?id=${id}`);
  await expect(page.getByText("Approved and saved.")).toBeVisible();
});

test("a proposal that is rejected with a note stays on the page as rejected", async ({
  page,
  account,
  gotoReady,
}) => {
  await createContact(page, { company: "Reject Client" });
  const id = await seedEmailProposal(account.email, "Reject Client", {
    before: null,
    after: "reject-card@example.test",
  });
  await gotoReady(`/approvals?id=${id}`);
  const card = page.getByRole("group", { name: /Change contact/ });
  await card.getByRole("button", { name: "Reject" }).click();
  await card.getByLabel(/Note for the assistant/).fill("Wrong contact");
  await card.getByRole("button", { name: "Reject change" }).click();
  await expect(card.getByText(/You rejected this change/)).toBeVisible();
  await expect(card.getByText("reject-card@example.test")).toBeVisible();
  // A rejection changes nothing.
  expect(await storedEmail(account.email, "Reject Client")).not.toBe(
    "reject-card@example.test",
  );
});

// On a phone the menu entry sits in the More sheet; a wide window has the sidebar.
const MENUS = [
  {
    name: "a wide window",
    viewport: { width: 1280, height: 720 },
    open: async (_page: Page) => {},
  },
  {
    name: "a phone",
    viewport: { width: 375, height: 812 },
    open: (page: Page) => page.getByRole("button", { name: "More" }).click(),
  },
];

for (const menu of MENUS) {
  test(`a suggestion of a connected app is listed with its host and in the menu on ${menu.name}`, async ({
    page,
    account,
    gotoReady,
  }) => {
    await page.setViewportSize(menu.viewport);
    await createContact(page, { company: "App Client" });
    await seedEmailProposal(
      account.email,
      "App Client",
      { before: null, after: "app-card@example.test" },
      APP,
    );
    await gotoReady("/approvals");
    await expect(
      page.getByText("e2e-approvals.example.test").first(),
    ).toBeVisible();
    const card = page.getByRole("group", { name: /Change contact/ });
    await expect(card.getByText("app-card@example.test")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Disconnect this app" }),
    ).toBeVisible();
    await menu.open(page);
    await expect(
      page.locator('a[href="/approvals"]:visible').first(),
    ).toBeVisible();
  });
}
