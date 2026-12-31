import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { RECEIPT_PNG, createContact } from "./helpers";
import { TYPED, seedBookedExpense, typeExpense } from "./typed-expense-rows";

const EXPENSE_PAGE = /\/expenses\/[0-9a-f-]{36}$/;

// A typed expense is checked against what the user already has. A match shows
// a panel before anything is saved; "Save as separate expense" saves it anyway.

test("a typed expense that matches shows a panel, and Save as separate expense keeps both", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, TYPED.number);
  await page.getByTestId("expense-save").click();

  const panel = page.getByTestId("expense-match-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(TYPED.number);
  await expect(page).toHaveURL(/\/expenses\/new/);

  await panel.getByRole("button", { name: "Save as separate expense" }).click();
  await page.waitForURL(EXPENSE_PAGE);
  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});

test("a typed expense with another number saves without a panel", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, "TYP-743-2");
  await page.getByTestId("expense-save").click();
  await page.waitForURL(EXPENSE_PAGE);
  await expect(page.getByTestId("expense-match-panel")).toHaveCount(0);
  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    2,
  );
});

test("a typed expense with a file that matches one expense can add the file to it", async ({
  page,
  account,
  gotoReady,
}) => {
  await seedBookedExpense(account.email);
  await gotoReady("/expenses/new");
  await typeExpense(page, TYPED.number);
  await page.locator('input[type="file"]').setInputFiles({
    name: "typed-receipt.png",
    mimeType: "image/png",
    buffer: RECEIPT_PNG,
  });
  await expect(page.getByText("typed-receipt.png")).toBeVisible();
  await page.getByTestId("expense-save").click();

  const panel = page.getByTestId("expense-match-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Add my file to it" }).click();

  await page.waitForURL(EXPENSE_PAGE);
  await expect(page.getByText("typed-receipt.png")).toBeVisible();
  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    1,
  );
});

test("a lost answer keeps the form, and Save again opens the saved expense once", async ({
  page,
  account: _account,
  gotoReady,
}) => {
  await gotoReady("/expenses/new");
  // The server saves, then the answer never reaches the page (first call only).
  let lost = false;
  await page.route("**/expenses/new", async (route) => {
    const request = route.request();
    if (
      lost ||
      request.method() !== "POST" ||
      !request.headers()["next-action"] ||
      // Other actions (a tax ID lookup) post to the same URL: lose only the save.
      !request.postData()?.includes("attemptId")
    ) {
      return route.continue();
    }
    lost = true;
    await route.fetch();
    return route.abort();
  });
  await typeExpense(page, "TYP-743-LOST");
  await page.getByTestId("expense-save").click();
  await expect(
    page.getByText(
      "No answer came back. Press the button again: a second expense will not be created.",
    ),
  ).toBeVisible();

  await page.getByTestId("expense-save").click();
  await page.waitForURL(EXPENSE_PAGE);
  await expect(page.getByTestId("expense-match-panel")).toHaveCount(0);

  await gotoReady("/expenses");
  await expect(page.locator('[data-testid="expense-row"]:visible')).toHaveCount(
    1,
  );
});

// A name this long wraps over several lines on a phone unless it is cut.
const LONG_SUPPLIER =
  "Meridian Continental Trading and Distribution Company of Northern European Agricultural Machinery and Equipment Wholesale Limited";

type CheckAnswer = {
  name: string;
  taxId: string;
  fails: boolean;
  /** What the check finds, saved before the form opens. */
  arrange: (page: Page) => Promise<unknown>;
  /** Lets the held answer through and checks what the form then shows. */
  answered: (page: Page, release: () => void) => Promise<void>;
};

const nothingSaved = async () => {};

async function offersTheNewContact(page: Page, release: () => void) {
  release();
  // The full name stays the accessible name; only the picture is cut.
  const add = page.getByRole("button", {
    name: `Add ${LONG_SUPPLIER} to your contacts`,
    exact: true,
  });
  await expect(add).toBeVisible();
  expect((await add.boundingBox())?.height).toBeLessThan(44);
}

// The tax ID check answers a while after the tax ID is typed. Whatever it
// answers, Save stays where it is, so a press that spans the answer still saves.
const CHECK_ANSWERS: CheckAnswer[] = [
  {
    name: "no contact has this tax ID",
    taxId: TYPED.taxId,
    fails: false,
    arrange: nothingSaved,
    answered: offersTheNewContact,
  },
  {
    name: "a contact has it",
    taxId: TYPED.taxId,
    fails: false,
    arrange: (page) =>
      createContact(page, {
        company: LONG_SUPPLIER,
        vatNumber: TYPED.taxId,
        type: "supplier",
      }),
    answered: async (page, release) => {
      release();
      const notice = page
        .getByRole("status")
        .filter({ hasText: /switching to/ });
      await expect(notice).toContainText(LONG_SUPPLIER);
      // One line: the text is cut by the box, not wrapped.
      expect((await notice.boundingBox())?.height).toBeLessThan(40);
      await expect(page.getByText(LONG_SUPPLIER, { exact: true })).toHaveCSS(
        "text-overflow",
        "ellipsis",
      );
    },
  },
  {
    name: "the check fails",
    taxId: TYPED.taxId,
    fails: true,
    arrange: nothingSaved,
    answered: async (page, release) => {
      const failed = page.waitForEvent("requestfailed");
      release();
      await failed;
    },
  },
  {
    name: "the tax ID is short",
    taxId: "12",
    fails: false,
    arrange: nothingSaved,
    answered: offersTheNewContact,
  },
];

// Desktop, and a phone, where the tax ID field and the Lookup button stack.
for (const [answerCase, width] of CHECK_ANSWERS.flatMap((c) =>
  [1280, 375].map((w) => [c, w] as const),
)) {
  test(`Save does not move at ${width}px when ${answerCase.name}, and a press across the answer saves`, async ({
    page,
    account: _account,
    gotoReady,
  }) => {
    // Tall enough that Save is on screen and clear of the assistant button,
    // so the pointer stays on it.
    await page.setViewportSize({ width, height: 2400 });
    await answerCase.arrange(page);
    await gotoReady("/expenses/new");
    // Hold the answer of the tax ID check until the pointer is down on Save.
    let asked!: () => void;
    const checkSent = new Promise<void>((resolve) => (asked = resolve));
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/expenses/new", async (route) => {
      const request = route.request();
      const check =
        request.method() === "POST" &&
        !!request.headers()["next-action"] &&
        !request.postData()?.includes("attemptId") &&
        !!request.postData()?.includes(answerCase.taxId);
      if (!check) return route.continue();
      const response = answerCase.fails ? null : await route.fetch();
      asked();
      await held;
      return response ? route.fulfill({ response }) : route.abort();
    });
    await typeExpense(page, "TYP-743-HELD", answerCase.taxId, LONG_SUPPLIER);
    await checkSent;

    const save = page.getByTestId("expense-save");
    const before = await save.boundingBox();
    if (!before) throw new Error("Save has no box");
    await page.mouse.move(
      before.x + before.width / 2,
      before.y + before.height / 2,
    );
    await page.mouse.down();
    await answerCase.answered(page, answer);
    const after = await save.boundingBox();
    test.info().annotations.push({
      type: "save-y",
      description: `${width}px, ${answerCase.name}: ${before.y} -> ${after?.y}`,
    });
    // Layout can differ by a hundredth of a pixel; a real shift is 28 px or more.
    expect(
      after?.y,
      `${width}px, ${answerCase.name}: Save y ${before.y} -> ${after?.y}`,
    ).toBeCloseTo(before.y, 0);
    await page.mouse.up();
    await page.waitForURL(EXPENSE_PAGE);
    await page.unrouteAll({ behavior: "wait" });
  });
}
