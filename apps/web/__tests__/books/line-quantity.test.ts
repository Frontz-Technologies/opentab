import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  InvalidContentError,
  updateDocument,
  type ContentInput,
} from "@/lib/books";
import { asApp, createDraftInvoice, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgId = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const line = (quantity: string) => ({
  name: "Work",
  quantity,
  unitPrice: "10.00",
  taxes: [{ taxType: "vat" as const, categoryCode: "S", rate: "24" }],
});
const save = async (content: ContentInput) => {
  const id = await createDraftInvoice(db, orgId, {});
  return asApp(db, orgId, (tx) =>
    updateDocument(tx, { orgId, documentId: id, changes: {}, content }),
  );
};

describe("a line with quantity 0 or less", () => {
  it("is refused with its number before anything is stored", async () => {
    const e = await save({
      mode: "computed",
      lines: [line("1"), line("0.0000")],
    }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(InvalidContentError);
    expect(e).toMatchObject({ code: "quantity_not_positive", line: 2 });
  });

  it("refuses a negative quantity the same way", async () => {
    const e = await save({ mode: "computed", lines: [line("-1")] }).catch(
      (x: unknown) => x,
    );
    expect(e).toMatchObject({ code: "quantity_not_positive", line: 1 });
  });

  it("keeps a small positive quantity", async () => {
    await expect(
      save({ mode: "computed", lines: [line("0.0001")] }),
    ).resolves.toBeTruthy();
  });
});
