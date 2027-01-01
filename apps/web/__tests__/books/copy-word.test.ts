import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  countryIntegrationSubmissions as submissions,
} from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { searchDocuments } from "@/lib/books";
import { copyWord, copyWordOf } from "@/lib/country";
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

describe("the word of the copy: one rule in TypeScript, one in SQL", () => {
  it("is the same word for every status, attempt count, error code and answer", async () => {
    let cases = 0;
    for (const status of Object.values(STATUS)) {
      for (const attemptCount of [0, 1, 2]) {
        for (const errorCode of [null, "SEND_UNCLEAR", "OTHER"]) {
          for (const hasResponse of [false, true]) {
            await db.delete(submissions).where(eq(submissions.orgId, org));
            await db.insert(submissions).values({
              orgId: org,
              countryCode: "GR",
              kind: "stub",
              documentId: doc,
              status,
              attemptCount,
              errorCode,
              responseJson: hasResponse ? { ok: false } : null,
            });
            const { rows } = await searchDocuments(db, {
              orgId: org,
              kinds: ["invoice"],
            });
            const found = rows.find((r) => r.doc.id === doc)!;
            // A refusal before anything was sent is no attempt.
            const expected =
              status === STATUS.FAILED && attemptCount === 0
                ? null
                : copyWord({ status, errorCode, attemptCount, hasResponse });
            expect(
              found.copyStatus === null
                ? null
                : copyWordOf(found.copyStatus, found.copyUnclear),
              JSON.stringify({ status, attemptCount, errorCode, hasResponse }),
            ).toBe(expected);
            cases++;
          }
        }
      }
    }
    expect(cases).toBe(Object.values(STATUS).length * 18);
  });

  it("gives a failed send with no clear answer its own word, not failed", () => {
    const row = { attemptCount: 1, hasResponse: false, errorCode: null };
    expect(copyWord({ ...row, status: STATUS.FAILED })).toBe("unclear");
    expect(
      copyWord({ ...row, status: STATUS.FAILED, errorCode: "BAD_VAT" }),
    ).toBe("failed");
    expect(copyWord({ ...row, status: STATUS.PENDING })).toBe("pending");
  });
});
