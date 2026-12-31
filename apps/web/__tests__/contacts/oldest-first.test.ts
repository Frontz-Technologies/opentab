import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDb,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import { setSharedDb } from "../helpers/shared-db-mock";
import { insertContact } from "../helpers/contact-tax";

const { sessionMock } = vi.hoisted(() => ({ sessionMock: vi.fn() }));

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("../helpers/shared-db-mock")).sharedPoolModule(),
);
vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { findContactByTaxId } from "@/app/(app)/expenses/bill-supplier-actions";
import { matchSupplier } from "@/lib/expenses/supplier-matching";

// Two contacts with one tax ID: the oldest one answers, whatever the
// order the database reads its rows in.

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let oldest: string;

describe("two contacts with one tax ID", () => {
  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    setSharedDb(db);
    const [org] = await db
      .insert(organisations)
      .values(testOrg({ name: "O", slug: "oldest-first", countryCode: "GR" }))
      .returning();
    orgId = org.id;
    const add = (name: string, createdAt: string) =>
      insertContact(
        db,
        {
          orgId,
          displayName: name,
          type: "supplier",
          countryCode: "GR",
          createdAt: new Date(createdAt),
        },
        { vatNumber: "123456789" },
      );
    // The newer one is written first, so row order says the opposite.
    await add("Newer", "2026-02-01");
    oldest = (await add("Older", "2026-01-01")).id;
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: orgId, countryCode: "GR" },
    });
  });
  afterAll(async () => teardown());

  it("matchSupplier returns the oldest", async () => {
    expect((await matchSupplier(db, orgId, "123456789", null))?.contactId).toBe(
      oldest,
    );
  });

  it("findContactByTaxId returns the oldest", async () => {
    expect(await findContactByTaxId({ taxId: "123456789" })).toMatchObject({
      ok: true,
      data: { contact: { id: oldest } },
    });
  });
});
