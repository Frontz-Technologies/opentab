import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import {
  attachToInvoice,
  seedInvoice,
  seedOrgWithUser,
} from "./helpers/accountant-package-fixture";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { collectPackageDocuments } from "@/lib/accountant-package/collect-documents";

const PERIOD = "2026-03";

describe("collectPackageDocuments invoice files", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(db, "collect-a");
  });

  afterAll(async () => {
    await teardown();
  });

  const sourceOf = async (id: string) =>
    (await collectPackageDocuments(org.orgId, PERIOD)).find(
      (e) => e.documentId === id,
    )?.source;

  it("uses the stored original of an invoice made here", async () => {
    const inv = await seedInvoice(db, org, { origin: "opentab" });
    const key = `${org.orgId}/invoices/a.pdf`;
    await attachToInvoice(db, inv.id, key);
    expect(await sourceOf(inv.id)).toMatchObject({ kind: "stored", key });
  });

  it("renders our own layout only without a stored original", async () => {
    const inv = await seedInvoice(db, org, { origin: "opentab" });
    expect(await sourceOf(inv.id)).toEqual({
      kind: "invoice-render",
      id: inv.id,
    });
  });

  it("uses the stored file of an external invoice, else marks it unavailable", async () => {
    const withFile = await seedInvoice(db, org, { origin: "external" });
    await attachToInvoice(db, withFile.id, `${org.orgId}/invoices/b.pdf`);
    const without = await seedInvoice(db, org, { origin: "external" });
    expect(await sourceOf(withFile.id)).toMatchObject({ kind: "stored" });
    expect(await sourceOf(without.id)).toEqual({ kind: "unavailable" });
  });
});
