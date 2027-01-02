// The database refuses values outside the lists the code uses, and overlapping closed periods.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;
const orgId = randomUUID();
let itemId: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  await db.execute(
    sql`insert into organisation (id, name, slug, country_code, default_currency, time_zone) values (${orgId}, 'Checks', 'checks', 'CH', 'EUR', 'UTC')`,
  );
  const item = await db.execute(
    sql`insert into inbox_item (org_id, kind, source, direction) values (${orgId}, 'bill', 'mailbox', 'purchase') returning id`,
  );
  itemId = item.rows[0].id as string;
});

afterAll(async () => {
  await teardown();
});

const run = (text: string) => db.execute(sql.raw(text));
const expectRefused = (text: string, constraint: string) =>
  expect(run(text)).rejects.toMatchObject({ cause: { constraint } });

const item = (column: string, value: string) =>
  `insert into inbox_item (org_id, kind, direction, ${column === "source" ? "source" : `source, ${column}`}) values ('${orgId}', 'bill', 'purchase', ${column === "source" ? `'${value}'` : `'mailbox', '${value}'`})`;
const flag = (kind: string, status: string, subject: string | null) =>
  `insert into document_flag (org_id, kind, status, inbox_item_id) values ('${orgId}', '${kind}', '${status}', ${subject ? `'${subject}'` : "null"})`;
const period = (from: string, to: string) =>
  `insert into fiscal_period (org_id, starts_on, ends_on, closed_at) values ('${orgId}', '${from}', '${to}', now())`;

describe("value checks", () => {
  it.each([
    ["source", "upload", "inbox_item_source_check"],
    ["pdf_state", "done", "inbox_item_pdf_state_check"],
    ["link_method", "guess", "inbox_item_link_method_check"],
  ])("refuses an unknown inbox %s", async (column, value, constraint) => {
    await expectRefused(item(column, value), constraint);
  });

  it("refuses an unknown flag kind or status, and a flag about nothing", async () => {
    await expectRefused(
      flag("test", "open", itemId),
      "document_flag_kind_check",
    );
    await expectRefused(
      flag("possible_duplicate", "closed", itemId),
      "document_flag_status_check",
    );
    await expectRefused(
      flag("possible_duplicate", "open", null),
      "document_flag_subject_check",
    );
  });

  it("refuses an unknown submission status", async () => {
    await expectRefused(
      `insert into country_integration_submission (org_id, country_code, kind, status) values ('${orgId}', 'GR', 'mydata', 10)`,
      "country_integration_submission_status_check",
    );
  });

  it("refuses a closed period sharing a day with another, not with a reopened one", async () => {
    await run(period("2026-01-01", "2026-01-31"));
    await expectRefused(
      period("2026-01-31", "2026-02-28"),
      "fiscal_period_no_overlap",
    );
    await run(period("2026-02-01", "2026-02-28"));
    await run(
      `update fiscal_period set reopened_at = now() where org_id = '${orgId}' and starts_on = '2026-01-01'`,
    );
    await expect(
      run(period("2026-01-15", "2026-01-20")),
    ).resolves.toBeDefined();
  });
});
