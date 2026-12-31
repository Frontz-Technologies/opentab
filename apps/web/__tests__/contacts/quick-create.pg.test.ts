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
import { addContactTaxFields, lockedContactIdByTaxId } from "@/lib/contacts";
import { invoice } from "../helpers/mydata-sync-fixtures";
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { createSupplierContact } from "@/app/(app)/expenses/bill-supplier-actions";
import { clientContactFor } from "@/lib/country/providers/gr/integrations/mydata/inbound/contacts";
import { testOrg } from "@opentab/db/test-utils";

const base = "../../lib/country/providers/gr/integrations/mydata/inbound";
const { prepareReceived } = await import(`${base}/received-builder`);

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
        clientContactFor(
          ORG,
          { vatNumber: "777123456", country: "GR" } as never,
          "Looked up",
        ),
      );
      expect(out.waited).toBe(true);
      expect(out.result.id).toBe(out.heldId);
      expect(out.rows).toHaveLength(1);
    });

    it("the received document supplier waits for it and uses the holder contact", async () => {
      const parsed = invoice("500000000000901", {
        issuerVat: "888123456",
        issuerCountry: "GR",
        issuerName: "Late Supplier SA",
      });
      const row = {
        orgId: ORG,
        kind: "invoice",
        source: "mydata_received",
        reviewReason: null,
        counterpartyName: "Late Supplier SA",
        counterpartyTaxId: "888123456",
        documentNumber: "A 0901",
        issueDate: null,
        currency: "EUR",
        amount: "10.00",
        bookedVat: null,
      };
      const out = await overlapped("888123456", "GR", () =>
        prepareReceived(ORG, row, parsed),
      );
      expect(out.waited).toBe(true);
      const planned = out.result as {
        bill: { document: { contactId: string } };
      } | null;
      expect(planned?.bill.document.contactId).toBe(out.heldId);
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
