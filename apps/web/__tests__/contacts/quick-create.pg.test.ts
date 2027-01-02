/**
 * Two quick creates of one supplier tax ID at the same moment, on two
 * connections: one contact comes out, and both calls return it. PGlite has one
 * connection, so this runs only against real PostgreSQL (TENANCY_PG=1, see
 * tenancy.pg.test.ts); CI fails it there when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createDb } from "@opentab/db";
import {
  addContactTaxFields,
  lockedContactIdByTaxId,
  sourceContactId,
} from "@/lib/contacts";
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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { addSupplierContact } from "@/app/(app)/expenses/bill-supplier-actions";
import { testOrg } from "@opentab/db/test-utils";

const enabled = process.env.TENANCY_PG === "1";
const ORG = randomUUID();
let owner: ReturnType<typeof createDb>;

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("two quick creates of one tax ID", () => {
  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 4 });
    holder.db = owner;
    await owner.insert(organisations).values(
      testOrg({
        id: ORG,
        name: "Quick",
        slug: `quick-${ORG.slice(0, 8)}`,
        countryCode: "GR",
      }),
    );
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
      addSupplierContact({ supplierName: name, supplierVat: "EL555123456" });
    const [a, b] = await Promise.all([make("First"), make("Second")]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.data.id).toBe(b.data.id);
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
      addSupplierContact({
        supplierName: "Quick",
        supplierVat: "EL666123456",
      }),
      sourceContactId(owner, ORG, "client", {
        taxId: "666123456",
        country: "GR",
        name: "Looked up",
      }),
    ]);
    expect(quick.ok).toBe(true);
    if (!quick.ok) return;
    expect(looked).toBe(quick.data.id);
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

  describe("a writer that meets one holding the tax ID lock", () => {
    /**
     * Holds the lock of a tax ID in an open transaction, starts `run`, checks
     * that it waits, then makes the contact in the holder and commits: `run`
     * must find that contact and make none of its own.
     */
    async function overlapped<T>(
      vat: string,
      country: string,
      run: () => Promise<T>,
    ) {
      let started: Promise<T> | undefined;
      let heldId = "";
      let waited = false;
      await owner.transaction(async (tx) => {
        expect(
          await lockedContactIdByTaxId(tx, ORG, vat, "GR", country),
        ).toBeUndefined();
        started = run();
        const first = await Promise.race([
          started.then(() => "done" as const),
          new Promise<"waiting">((r) => setTimeout(() => r("waiting"), 1500)),
        ]);
        waited = first === "waiting";
        const [held] = await tx
          .insert(contacts)
          .values({
            orgId: ORG,
            type: "supplier",
            displayName: `Holder ${vat}`,
            countryCode: country,
          })
          .returning({ id: contacts.id });
        await addContactTaxFields(
          tx,
          ORG,
          held.id,
          { vatNumber: vat },
          country,
        );
        heldId = held.id;
      });
      const result = await started!;
      const rows = await owner
        .select({ id: contactIdentifiers.contactId })
        .from(contactIdentifiers)
        .where(
          and(
            eq(contactIdentifiers.orgId, ORG),
            eq(contactIdentifiers.value, vat),
          ),
        );
      return { result, heldId, waited, rows };
    }

    it("the myDATA client lookup waits for it and returns the holder contact", async () => {
      const out = await overlapped("777123456", "GR", () =>
        sourceContactId(owner, ORG, "client", {
          taxId: "777123456",
          country: "GR",
          name: "Looked up",
        }),
      );
      expect(out.waited).toBe(true);
      expect(out.result).toBe(out.heldId);
      expect(out.rows).toHaveLength(1);
    });

    it("the received document supplier waits for it and uses the holder contact", async () => {
      const out = await overlapped("888123456", "GR", () =>
        sourceContactId(owner, ORG, "supplier", {
          taxId: "888123456",
          country: "GR",
          name: "Late Supplier SA",
        }),
      );
      expect(out.waited).toBe(true);
      expect(out.result).toBe(out.heldId);
      expect(out.rows).toHaveLength(1);
      expect(
        await owner
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.orgId, ORG),
              inArray(contacts.displayName, [
                "Late Supplier SA",
                "Holder 888123456",
              ]),
            ),
          ),
      ).toHaveLength(1);
    });
  });
});
