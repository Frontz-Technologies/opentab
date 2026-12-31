import { expect, test, goReady } from "./fixtures";
import {
  closeSeed,
  seedDocuments,
  setTestOrgCountry,
  setTestUserRole,
} from "./seed";

const NO_PERMISSION = "You don't have permission to do this.";

// A role that lost settings.manage after the form was opened: the save is
// refused and the screen shows the shared message, never an error page.
for (const [path, button] of [
  ["/settings/numbering", "Save numbering settings"],
  ["/settings/organisation", "Save changes"],
  ["/settings/integrations/ai", "Save AI settings"],
] as const) {
  test(`${path}: a refused save shows the permission message`, async ({
    page,
    account,
  }) => {
    await goReady(page, path);
    await setTestUserRole("accountant", account.email);
    try {
      await page.getByRole("button", { name: button, exact: true }).click();
      // The shared toast, not a banner that can sit off-screen on a long form.
      await expect(
        page.locator("[data-sonner-toast]").filter({ hasText: NO_PERMISSION }),
      ).toBeVisible();
    } finally {
      await setTestUserRole("owner", account.email);
    }
  });
}

test("a role without settings.manage gets no editable organisation or myDATA form", async ({
  page,
  account,
}) => {
  await setTestOrgCountry(account.email, "GR");
  // Control: the owner gets the form, so the empty page below is the role's doing.
  await goReady(page, "/settings/integrations/mydata");
  await expect(page).toHaveURL(/\/settings\/integrations\/mydata$/);
  await expect(page.locator('input[name="subscriptionKey"]')).toBeVisible();

  await setTestUserRole("accountant", account.email);
  try {
    await goReady(page, "/settings/organisation");
    await expect(page.getByText(NO_PERMISSION)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save changes", exact: true }),
    ).toHaveCount(0);

    await goReady(page, "/settings/integrations/mydata");
    await expect(page.getByText(NO_PERMISSION)).toBeVisible();
    await expect(page.locator('input[name="subscriptionKey"]')).toHaveCount(0);
  } finally {
    await setTestUserRole("owner", account.email);
    await closeSeed();
  }
});

test("a refused contact create shows the permission message as a toast", async ({
  page,
  account,
}) => {
  await goReady(page, "/contacts/new");
  await page.locator('input[name="company"]').fill("Refused Contact");
  await setTestUserRole("accountant", account.email);
  try {
    await page
      .getByRole("button", { name: "Add Contact", exact: true })
      .click();
    await expect(page.getByText(NO_PERMISSION)).toBeVisible();
  } finally {
    await setTestUserRole("owner", account.email);
  }
});

test("the company currency is fixed once the company has records", async ({
  page,
  account,
}) => {
  await goReady(page, "/settings/organisation");
  const currency = page.getByRole("button", { name: /^EUR/ });
  // Control: no records yet, so the field is open.
  await expect(currency).toBeEnabled();

  await seedDocuments(account.email);
  await goReady(page, "/settings/organisation");
  await expect(currency).toBeDisabled();
  await expect(currency).toHaveAccessibleDescription(
    /cannot be changed any more/,
  );

  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByText("Changes saved successfully")).toBeVisible();
});
