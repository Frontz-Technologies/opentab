import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { inboxItems } from "@opentab/db/schema";
import { createTestDb } from "@opentab/db/test-utils";
import { datedSource, sourceDateSql } from "@/lib/inbox/source-date";
import { storedRecord } from "./helpers/bill-matching-fixtures";
import { seedOrg } from "./helpers/documents-fixtures";

const fetchedAt = new Date("2020-01-15T10:00:00Z");
const mail = (date: unknown) => ({
  issueDate: null,
  rawPayloadJson: { mail: { date } },
  fetchedAt,
});

const dated = (row: Parameters<typeof datedSource>[0]) =>
  datedSource(row, "Europe/Athens");

describe("datedSource", () => {
  it("keeps a real mail date, leap day included", () => {
    expect(dated(mail("2026-03-10")).date).toBe("2026-03-10");
    expect(dated(mail("2028-02-29")).date).toBe("2028-02-29");
  });

  it("falls back to the fetch day for a date that does not exist", () => {
    expect(dated(mail("2026-02-31")).date).toBe("2020-01-15");
    expect(dated(mail("2027-02-29")).date).toBe("2020-01-15");
    expect(dated(mail("0000-01-01")).date).toBe("2020-01-15");
    expect(dated(mail(42)).date).toBe("2020-01-15");
  });

  it("prefers the document date", () => {
    expect(dated({ ...mail("2026-03-10"), issueDate: "2026-01-02" }).date).toBe(
      "2026-01-02",
    );
  });

  it("takes the fetch moment's day in the company's zone", () => {
    const late = new Date("2020-01-15T22:30:00Z");
    expect(dated({ ...mail(null), fetchedAt: late })).toEqual({
      date: "2020-01-16",
      basis: "fetched",
    });
  });
});

describe("sourceDateSql", () => {
  it("gives the same fetch day as the code", async () => {
    const { db, teardown } = await createTestDb();
    const row = await storedRecord(db, await seedOrg(db, "dates"), {
      issueDate: null,
      fetchedAt: new Date("2020-01-15T22:30:00Z"),
    });
    const [{ date }] = await db
      .select({ date: sourceDateSql("Europe/Athens") })
      .from(inboxItems)
      .where(eq(inboxItems.id, row.id));
    await teardown();
    expect(date).toBe("2020-01-16");
  });
});
