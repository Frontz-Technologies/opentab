import { expect, test } from "./fixtures";
import { CARD_NUMBERS, seedCreditNoteCards } from "./credit-note-cards-rows";

// Inbox cards of sale credit notes: the number conflict links to its credit
// note, and a cancelled record with no target says what happened.

test("a sale credit note card links to its credit note; a cancelled record says it booked nothing", async ({
  page,
  account,
  gotoReady,
}) => {
  const creditNoteId = await seedCreditNoteCards(account.email);
  await gotoReady("/inbox");

  const cancelled = page
    .locator("li")
    .filter({ hasText: CARD_NUMBERS.cancelledRecord })
    .first();
  await expect(
    cancelled.getByText(
      "The tax office cancelled this record. Nothing was booked for it.",
    ),
  ).toBeVisible();

  await page.getByRole("link", { name: CARD_NUMBERS.creditNote }).click();
  await expect(page).toHaveURL(new RegExp(`/credit-notes/${creditNoteId}$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/inbox/);
});
