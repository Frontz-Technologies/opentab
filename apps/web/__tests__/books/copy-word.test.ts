import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  countryIntegrationSubmissions as submissions,
} from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { searchDocuments } from "@/lib/books";
import { copyWordOf } from "@/lib/country";
import { createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let doc: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  doc = await createDocument(db, org, "invoice", {});
});
afterAll(async () => teardown());

/** The row's `unclear` and the word a document list shows for it. */
async function stored(
  status: number,
  attemptCount: number,
  errorCode: string | null = null,
  hasResponse = false,
) {
  await db.delete(submissions).where(eq(submissions.orgId, org));
  const [row] = await db
    .insert(submissions)
    .values({
      orgId: org,
      countryCode: "GR",
      kind: "stub",
      documentId: doc,
      status,
      attemptCount,
      errorCode,
      responseJson: hasResponse ? { ok: false } : null,
    })
    .returning();
  const { rows } = await searchDocuments(db, {
    orgId: org,
    kinds: ["invoice"],
  });
  const found = rows.find((r) => r.doc.id === doc)!;
  const word =
    found.copyStatus === null
      ? null
      : copyWordOf(found.copyStatus, found.copyUnclear);
  return [row.unclear, word];
}

describe("an unclear send, stored on its row", () => {
  it("is a failed send that went out and got no clear answer", async () => {
    for (const status of [STATUS.FAILED, STATUS.FAILED_PERMANENT]) {
      expect(await stored(status, 1)).toEqual([true, "unclear"]);
      expect(await stored(status, 2, "SEND_UNCLEAR", true)).toEqual([
        true,
        "unclear",
      ]);
      expect((await stored(status, 1, "BAD_VAT"))[0]).toBe(false);
      expect((await stored(status, 1, null, true))[0]).toBe(false);
      expect((await stored(status, 0, "SEND_UNCLEAR"))[0]).toBe(false);
    }
  });

  it("is never a send in another state", async () => {
    for (const status of Object.values(STATUS)) {
      if (status === STATUS.FAILED || status === STATUS.FAILED_PERMANENT) {
        continue;
      }
      expect((await stored(status, 1, "SEND_UNCLEAR"))[0]).toBe(false);
    }
  });

  it("keeps the other words, and a refusal before sending is no copy", async () => {
    expect(await stored(STATUS.FAILED, 1, "BAD_VAT")).toEqual([
      false,
      "failed",
    ]);
    expect(await stored(STATUS.PENDING, 0)).toEqual([false, "pending"]);
    expect(await stored(STATUS.FAILED, 0, "BAD_VAT")).toEqual([false, null]);
  });
});
