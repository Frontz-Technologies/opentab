import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { assertPeriodOpen, PeriodClosedError } from "@/lib/books";
import {
  asApp,
  closePeriod,
  createDraftInvoice,
  createOrg,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  await closePeriod(db, orgA, "2026-01-01", "2026-03-31");
  await closePeriod(db, orgA, "2025-01-01", "2025-12-31", false);
  await closePeriod(db, orgB, "2026-04-01", "2026-06-30");
});
afterAll(async () => {
  await teardown();
});

describe("assertPeriodOpen", () => {
  it.each([
    ["first day of a closed period", ["2026-01-01"], true],
    ["last day of a closed period", ["2026-03-31"], true],
    ["day after the period", ["2026-04-01"], false],
    ["day before the period", ["2025-12-31"], false],
    ["a reopened period", ["2025-06-01"], false],
    ["one closed date among open ones", ["2026-05-01", "2026-02-01"], true],
    ["no dates", [], false],
    ["only empty dates", [null, undefined], false],
    ["another organisation's closed period", ["2026-05-01"], false],
  ])("%s", async (_name, dates, refused) => {
    const run = asApp(db, orgA, (tx) =>
      assertPeriodOpen(tx, orgA, dates as (string | null)[]),
    );
    if (refused) await expect(run).rejects.toBeInstanceOf(PeriodClosedError);
    else await expect(run).resolves.toBeUndefined();
  });

  it("names the date and the period", async () => {
    const err = await asApp(db, orgA, (tx) =>
      assertPeriodOpen(tx, orgA, ["2026-05-01", "2026-02-01"]),
    ).catch((e: unknown) => e as PeriodClosedError);
    expect(err).toMatchObject({
      date: "2026-02-01",
      startsOn: "2026-01-01",
      endsOn: "2026-03-31",
    });
  });
});

describe("saveDocumentContent in a closed period", () => {
  const content = { mode: "computed" as const, lines: [] };

  it("refuses a document dated inside it and an edit moving into it", async () => {
    const { saveDocumentContent } = await import("@/lib/books");
    const inside = await createDraftInvoice(db, orgA, {
      issueDate: "2026-03-31",
    });
    await expect(
      asApp(db, orgA, (tx) =>
        saveDocumentContent(tx, {
          orgId: orgA,
          documentId: inside,
          content,
        }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);

    const open = await createDraftInvoice(db, orgA, {
      issueDate: "2026-04-01",
    });
    await expect(
      asApp(db, orgA, (tx) =>
        saveDocumentContent(tx, {
          orgId: orgA,
          documentId: open,
          issueDate: "2026-03-31",
          content,
        }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    await expect(
      asApp(db, orgA, (tx) =>
        saveDocumentContent(tx, {
          orgId: orgA,
          documentId: open,
          issueDate: "2026-04-02",
          content,
        }),
      ),
    ).resolves.toBeDefined();
  });
});
