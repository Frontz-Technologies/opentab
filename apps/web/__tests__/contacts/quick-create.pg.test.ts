/**
 * Two quick creates of one supplier tax ID at the same moment, on two
 * connections: one contact comes out, and both calls return it. PGlite has one
 * connection, so this runs only against real PostgreSQL (TENANCY_PG=1, see
 * tenancy.pg.test.ts); CI fails it there when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createDb } from "@opentab/db";
import {
  contactIdentifiers,
  contacts,
  organisations,
} from "@opentab/db/schema";

const { holder, sessionMock } = vi.hoisted(() => ({
  holder: { db: null as unknown },
  sessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return holder.db;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: sessionMock }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  authorize: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createSupplierContact } from "@/app/(app)/expenses/actions";
import { clientContactFor } from "@/lib/country/providers/gr/integrations/mydata/inbound/contacts";

const enabled = process.env.TENANCY_PG === "1";
const ORG = randomUUID();
let owner: ReturnType<typeof createDb>;

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG is required in CI");
});

describe.skipIf(!enabled)("two quick creates of one tax ID", () => {
  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 4 });
    holder.db = owner;
    await owner.insert(organisations).values({
      id: ORG,
      name: "Quick",
      slug: `quick-${ORG.slice(0, 8)}`,
      countryCode: "GR",
    });
    sessionMock.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: ORG, countryCode: "GR" },
    });
  });
  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, ORG));
  });

  it("make one contact with one identifier, and both calls return it", async () => {
    const make = (name: string) =>
      createSupplierContact({ supplierName: name, supplierVat: "EL555123456" });
    const [a, b] = await Promise.all([make("First"), make("Second")]);
    expect(a.success && b.success).toBe(true);
    if (!a.success || !b.success) return;
    expect(a.contact.id).toBe(b.contact.id);
    expect(
      await owner.select().from(contacts).where(eq(contacts.orgId, ORG)),
    ).toHaveLength(1);
    expect(
      await owner
        .select()
        .from(contactIdentifiers)
        .where(eq(contactIdentifiers.orgId, ORG)),
    ).toHaveLength(1);
  });

  it("a quick create during a myDATA lookup makes one contact, and both return it", async () => {
    const [quick, looked] = await Promise.all([
      createSupplierContact({
        supplierName: "Quick",
        supplierVat: "EL666123456",
      }),
      clientContactFor(
        ORG,
        { vatNumber: "666123456", country: "GR" } as never,
        "Looked up",
      ),
    ]);
    expect(quick.success).toBe(true);
    if (!quick.success) return;
    expect(looked.id).toBe(quick.contact.id);
    const rows = await owner
      .select()
      .from(contactIdentifiers)
      .where(
        and(
          eq(contactIdentifiers.orgId, ORG),
          eq(contactIdentifiers.value, "666123456"),
        ),
      );
    expect(rows).toHaveLength(1);
  });
});
