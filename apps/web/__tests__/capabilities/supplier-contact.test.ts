import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  auditEvents,
  contactIdentifiers,
  contacts,
  organisations,
  users,
} from "@opentab/db/schema";
import {
  createTestDb,
  testOrg,
  type TestDatabase,
} from "@opentab/db/test-utils";
import { execute } from "@/lib/capabilities";
import { ctxFor, ORG, USER } from "../helpers/capability-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  await db
    .insert(organisations)
    .values(testOrg({ id: ORG, name: "O", slug: "supplier-add" }));
  await db
    .insert(users)
    .values({ id: USER, name: "U", email: "u@example.test" } as never);
});
afterAll(() => teardown());

const run = <T>(name: Parameters<typeof execute>[0], input: unknown) =>
  execute(name, input, ctxFor(db as never)) as Promise<
    { ok: true; data: T } | { ok: false; error: { code: string } }
  >;

type Option = { id: string; vatNumber: string | null };

describe("adding a supplier from an expense", () => {
  it("makes one contact for a tax ID added twice, with its audit rows", async () => {
    const input = {
      supplierName: "Vendor",
      supplierVat: "el 099999999",
      taxOffice: "Office C",
    };
    const first = await run<Option>("add_supplier_contact", input);
    const second = await run<Option>("add_supplier_contact", {
      ...input,
      supplierName: "Another name",
    });
    if (!first.ok || !second.ok) throw new Error("refused");
    expect(second.data.id).toBe(first.data.id);
    expect(first.data.vatNumber).toBe("099999999");
    expect(await db.select().from(contacts)).toHaveLength(1);
    const [identifier] = await db.select().from(contactIdentifiers);
    expect(identifier).toMatchObject({
      countryCode: "GR",
      authority: "Office C",
    });
    const audit = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.orgId, ORG),
          eq(auditEvents.capability, "add_supplier_contact"),
        ),
      );
    expect(audit.map((a) => a.entityId)).toEqual([
      first.data.id,
      first.data.id,
    ]);
  });

  it("refuses a blank name", async () => {
    expect(
      await run("add_supplier_contact", {
        supplierName: "  ",
        supplierVat: "",
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: "supplierName", message: "contact_name_required" }],
      },
    });
  });

  it("finds the contact by any spelling of its tax ID, else none", async () => {
    expect(
      await run("find_contact_by_tax_id", { taxId: "EL 099999999" }),
    ).toMatchObject({
      ok: true,
      data: { contact: { vatNumber: "099999999" } },
    });
    expect(
      await run("find_contact_by_tax_id", { taxId: "088888888" }),
    ).toMatchObject({ ok: true, data: { contact: null } });
  });
});
