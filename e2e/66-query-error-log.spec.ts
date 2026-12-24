import { randomUUID } from "node:crypto";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { expect, test, goReady } from "./fixtures";
import { createContact, fillLineItem, pickClient } from "./helpers";

// CI sets the path of the app's output (e2e.yml). Without it a run on a laptop
// skips, and CI fails instead of passing on nothing.
const LOG = process.env.E2E_APP_LOG;

/** The part of the file after `from`: the lines the app wrote since. */
function readFrom(path: string, from: number): string {
  const size = statSync(path).size;
  const buffer = Buffer.alloc(Math.max(size - from, 0));
  const fd = openSync(path, "r");
  try {
    readSync(fd, buffer, 0, buffer.length, from);
  } finally {
    closeSync(fd);
  }
  return buffer.toString("utf8");
}

test("a quote the database refuses is logged with its SQLSTATE and no value", async ({
  page,
  account,
}) => {
  void account;
  if (!LOG) {
    expect(process.env.CI, "E2E_APP_LOG must be set in CI").toBeFalsy();
    test.skip(true, "E2E_APP_LOG is not set: no app output to read");
    return;
  }
  const run = randomUUID().slice(0, 8);
  const client = `Zephyrine ${run} Holdings`;
  const note = `Quokka ${run} remark`;
  await createContact(page, { company: client });
  await goReady(page, "/quotes/new");
  await pickClient(page, client);
  await page.getByRole("button", { name: "Add item" }).click();
  await fillLineItem(page, {
    name: "Refused work",
    qty: "1000000",
    price: "1000000",
  });
  await page.locator("textarea").first().fill(note);

  const before = statSync(LOG).size;
  await page.getByRole("button", { name: "Save draft" }).click();

  // A total of 10^12 fits no money column: the database refuses it (22003).
  await expect
    .poll(() => readFrom(LOG, before), { timeout: 30_000 })
    .toContain("22003");
  const written = readFrom(LOG, before);
  // Next's own `digest` shows that this is the output of the thrown error.
  expect(written).toContain("digest");
  expect(written).not.toContain(client);
  expect(written).not.toContain(note);
});
