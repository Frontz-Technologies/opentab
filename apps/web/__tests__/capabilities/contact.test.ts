import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

vi.mock("@/lib/business-lookup/orchestrator", () => ({
  lookupCompany: vi.fn(),
}));

import { z } from "zod";
import { eq } from "drizzle-orm";
import { PgSelectBase } from "drizzle-orm/pg-core";
import type { Db } from "@opentab/db";
import {
  contactIdentifiers,
  contacts,
  payments,
  organisations,
  documents,
} from "@opentab/db/schema";
import { closePeriod, reopenPeriod } from "@/lib/books";
import { contactTaxFieldsOf } from "@/lib/contacts";
import { insertContact } from "../helpers/contact-tax";
import { createExecutor, registry } from "@/lib/capabilities";
import { createContactSchema } from "@/lib/entities/contact";
import { currentTenant } from "@/lib/tenancy";
import { lookupCompany } from "@/lib/business-lookup/orchestrator";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  ORG,
  approvedAfterDryRun,
  ctxFor,
  setupDb,
} from "../helpers/capability-fixtures";
import { testOrg } from "@opentab/db/test-utils";

const OTHER = "22222222-2222-4222-8222-222222222222";
const UNKNOWN = "44444444-4444-4444-8444-444444444444";
const lookup = vi.mocked(lookupCompany);
const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(contacts);
  lookup.mockReset();
});

/** A form as it arrives: every field a string, empty when not filled. */
function fields(over: Record<string, unknown> = {}) {
  return {
    type: "client",
    classification: "business",
    company: "",
    firstName: "",
    lastName: "",
    email: "",
    defaultPaymentTerms: "",
    ...over,
  };
}

async function row(id: string) {
  const [found] = await db.select().from(contacts).where(eq(contacts.id, id));
  return found;
}

async function seed(orgId: string, name: string) {
  const [r] = await db
    .insert(contacts)
    .values({ orgId, displayName: name, company: name })
    .returning({ id: contacts.id });
  return r.id;
}

const idOf = (r: { ok: boolean; data?: unknown }) =>
  (r.data as { id: string }).id;

async function taxOf(id: string) {
  const [c] = await db
    .select({ country: contacts.countryCode })
    .from(contacts)
    .where(eq(contacts.id, id));
  return contactTaxFieldsOf(db, ORG, id, c?.country ?? null);
}

describe("create_contact", () => {
  it("stores the contact in the caller's org, empty text as null", async () => {
    const r = await execute(
      "create_contact",
      fields({ company: "Acme" }),
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect(await row(idOf(r))).toMatchObject({
      orgId: ORG,
      displayName: "Acme",
      company: "Acme",
      email: null,
    });
  });

  it("joins first and last name when there is no company", async () => {
    const r = await execute(
      "create_contact",
      fields({ firstName: "Ann", lastName: "Lee" }),
      ctxFor(db),
    );
    expect((await row(idOf(r))).displayName).toBe("Ann Lee");
  });

  it("rejects a contact with no name", async () => {
    const r = await execute("create_contact", fields(), ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(!r.ok && r.error.issues?.[0]?.path).toBe("company");
    expect(await db.select().from(contacts)).toHaveLength(0);
  });

  it("reads empty payment terms as none, not 0", async () => {
    const empty = await execute(
      "create_contact",
      fields({ company: "A" }),
      ctxFor(db),
    );
    expect((await row(idOf(empty))).defaultPaymentTerms).toBeNull();
    const thirty = await execute(
      "create_contact",
      fields({ company: "B", defaultPaymentTerms: "30" }),
      ctxFor(db),
    );
    expect((await row(idOf(thirty))).defaultPaymentTerms).toBe(30);
  });

  it("is forbidden for an accountant and writes nothing", async () => {
    const r = await execute(
      "create_contact",
      fields({ company: "A" }),
      ctxFor(db, { role: "accountant" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await db.select().from(contacts)).toHaveLength(0);
  });
});

describe("update_contact", () => {
  it("changes the company and the display name", async () => {
    const id = await seed(ORG, "Acme");
    const r = await execute(
      "update_contact",
      fields({ id, company: "Acme Ltd" }),
      ctxFor(db),
    );
    expect(r).toEqual({ ok: true, data: { id } });
    expect(await row(id)).toMatchObject({
      company: "Acme Ltd",
      displayName: "Acme Ltd",
    });
  });

  it("does not find another org's contact, and leaves it", async () => {
    const id = await seed(OTHER, "Other Co");
    const r = await execute(
      "update_contact",
      fields({ id, company: "Hijacked" }),
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await row(id)).toMatchObject({ orgId: OTHER, company: "Other Co" });
  });

  it("does not find an unknown id", async () => {
    const r = await execute(
      "update_contact",
      fields({ id: UNKNOWN, company: "X" }),
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("an agent patch with only an email keeps names, address and VAT", async () => {
    const r = await insertContact(
      db,
      {
        orgId: ORG,
        displayName: "Acme",
        company: "Acme",
        firstName: "Ann",
        lastName: "Lee",
        addressLine1: "1 Main St",
        city: "Athens",
        phone: "123",
      },
      { vatNumber: "EL123456789" },
    );
    const res = await execute(
      "update_contact",
      { id: r.id, email: "ann@example.com" },
      await approvedAfterDryRun(
        execute,
        db,
        "update_contact",
        ctxFor(db, { channel: "agent" }),
        {
          id: r.id,
          email: "ann@example.com",
        },
      ),
    );
    expect(res.ok).toBe(true);
    expect(await row(r.id)).toMatchObject({
      company: "Acme",
      firstName: "Ann",
      lastName: "Lee",
      displayName: "Acme",
      addressLine1: "1 Main St",
      city: "Athens",
      phone: "123",
      email: "ann@example.com",
    });
    expect((await taxOf(r.id)).vatNumber).toBe("EL123456789");
  });

  it("the diff of a real contact write is not empty", async () => {
    let created = {};
    const made = await execute(
      "create_contact",
      fields({ company: "Acme" }),
      ctxFor(db, { channel: "agent" }),
      { dryRun: true, onDiff: (d) => (created = d) },
    );
    expect(made.ok).toBe(true);
    expect(Object.keys(created)).toContain("displayName");
    const [r] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Acme", company: "Acme" })
      .returning({ id: contacts.id });
    let changed = {};
    await execute(
      "update_contact",
      { id: r.id, email: "ann@example.com" },
      ctxFor(db, { channel: "agent" }),
      { dryRun: true, onDiff: (d) => (changed = d) },
    );
    expect(changed).toEqual({
      email: { before: null, after: "ann@example.com" },
    });
  });

  it("an empty text clears that field only", async () => {
    const [r] = await db
      .insert(contacts)
      .values({
        orgId: ORG,
        displayName: "Acme",
        company: "Acme",
        city: "Athens",
        phone: "123",
      })
      .returning({ id: contacts.id });
    const res = await execute(
      "update_contact",
      { id: r.id, phone: "" },
      await approvedAfterDryRun(
        execute,
        db,
        "update_contact",
        ctxFor(db, { channel: "agent" }),
        {
          id: r.id,
          phone: "",
        },
      ),
    );
    expect(res.ok).toBe(true);
    expect(await row(r.id)).toMatchObject({ phone: null, city: "Athens" });
  });

  it("a patch that would leave no name is rejected and changes nothing", async () => {
    const id = await seed(ORG, "Acme");
    const res = await execute(
      "update_contact",
      { id, company: "" },
      await approvedAfterDryRun(
        execute,
        db,
        "update_contact",
        ctxFor(db, { channel: "agent" }),
        {
          id,
          company: "",
        },
      ),
    );
    expect(res).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: "company", message: "contact_name_required" }],
      },
    });
    expect(await row(id)).toMatchObject({ company: "Acme" });
  });

  it("locks the contact row before the name check", async () => {
    const id = await seed(ORG, "Acme");
    const lock = vi.spyOn(PgSelectBase.prototype, "for");
    try {
      const res = await execute(
        "update_contact",
        { id, email: "a@example.com" },
        await approvedAfterDryRun(
          execute,
          db,
          "update_contact",
          ctxFor(db, { channel: "agent" }),
          {
            id,
            email: "a@example.com",
          },
        ),
      );
      expect(res.ok).toBe(true);
      expect(lock).toHaveBeenCalledWith("no key update");
    } finally {
      lock.mockRestore();
    }
  });

  it("a last-name patch rebuilds the display name from the stored first name", async () => {
    const [r] = await db
      .insert(contacts)
      .values({
        orgId: ORG,
        displayName: "Ann Lee",
        firstName: "Ann",
        lastName: "Lee",
      })
      .returning({ id: contacts.id });
    const res = await execute(
      "update_contact",
      { id: r.id, lastName: "Kim" },
      await approvedAfterDryRun(
        execute,
        db,
        "update_contact",
        ctxFor(db, { channel: "agent" }),
        {
          id: r.id,
          lastName: "Kim",
        },
      ),
    );
    expect(res.ok).toBe(true);
    expect(await row(r.id)).toMatchObject({ displayName: "Ann Kim" });
  });
});

describe("delete_contact", () => {
  it("removes the row", async () => {
    const id = await seed(ORG, "Acme");
    const r = await execute("delete_contact", { id }, ctxFor(db));
    expect(r).toEqual({ ok: true, data: { id } });
    expect(await row(id)).toBeUndefined();
  });

  it("refuses a contact that a document names, with a reason", async () => {
    const id = await seed(ORG, "Billed Co");
    await db.insert(documents).values({
      orgId: ORG,
      kind: "invoice",
      typeCode: "380",
      direction: "sale",
      origin: "manual",
      issuer: "opentab",
      status: "draft",
      contactId: id,
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
    });
    const r = await execute("delete_contact", { id }, ctxFor(db));
    expect(r).toMatchObject({
      ok: false,
      error: {
        code: "invalid_state",
        issues: [{ message: "contact_has_documents" }],
      },
    });
    expect(await row(id)).toBeDefined();
    await db.delete(documents).where(eq(documents.contactId, id));
  });

  it("refuses a contact that a payment in a closed period names", async () => {
    const id = await seed(ORG, "Paid Co");
    await db.insert(payments).values({
      orgId: ORG,
      direction: "out",
      amount: "10.00",
      currencyCode: "EUR",
      exchangeRate: "1",
      paidOn: "2025-03-12",
      contactId: id,
      origin: "manual",
    });
    const now = new Date();
    const period = await closePeriod(db, {
      orgId: ORG,
      userId: null,
      startsOn: "2025-03-01",
      endsOn: "2025-03-31",
      now,
    });
    const r = await execute("delete_contact", { id }, ctxFor(db));
    expect(r).toMatchObject({
      ok: false,
      error: {
        code: "invalid_state",
        issues: [{ message: "contact_payment_period_closed" }],
      },
    });
    expect(await row(id)).toBeDefined();
    await reopenPeriod(db, {
      orgId: ORG,
      userId: null,
      id: period.id,
      now,
    });
    const reopened = await execute("delete_contact", { id }, ctxFor(db));
    expect(reopened).toMatchObject({ ok: true });
  });

  it("does not find another org's contact, and leaves it", async () => {
    const id = await seed(OTHER, "Other Co");
    const r = await execute("delete_contact", { id }, ctxFor(db));
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await row(id)).toBeDefined();
  });

  it("is not offered on the agent channel", async () => {
    const id = await seed(ORG, "Acme");
    const r = await execute(
      "delete_contact",
      { id },
      ctxFor(db, { channel: "agent" }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await row(id)).toBeDefined();
  });
});

describe("lookup_contact_vat", () => {
  it("cleans the tax ID and calls out with no transaction open", async () => {
    let tenant: unknown = "unset";
    lookup.mockImplementation(async () => {
      tenant = currentTenant();
      return {
        result: { name: "Acme SA", city: "Athens" },
        sourceUsed: "vies",
      };
    });
    const r = await execute(
      "lookup_contact_vat",
      { vatNumber: " EL 123 456 789 " },
      ctxFor(db),
    );
    expect(lookup).toHaveBeenCalledWith("EL123456789", ORG, "GR");
    expect(r).toEqual({
      ok: true,
      data: {
        company: { name: "Acme SA", city: "Athens" },
        sourceUsed: "vies",
      },
    });
    expect(tenant).toBeUndefined();
  });

  it("is not_found when no source knows the number", async () => {
    lookup.mockResolvedValue({ result: null, sourceUsed: null });
    const r = await execute(
      "lookup_contact_vat",
      { vatNumber: "EL0" },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("is open to an accountant", async () => {
    lookup.mockResolvedValue({
      result: { name: "Acme SA" },
      sourceUsed: "vies",
    });
    const r = await execute(
      "lookup_contact_vat",
      { vatNumber: "EL123456789" },
      ctxFor(db, { role: "accountant" }),
    );
    expect(r.ok).toBe(true);
  });
});

describe("contact payment terms are not coerced", () => {
  const withoutTerms = (over: Record<string, unknown> = {}) => {
    const { defaultPaymentTerms: _omit, ...rest } = fields(over);
    return rest;
  };

  it.each<[string, Record<string, unknown>]>([
    ["null", fields({ company: "A", defaultPaymentTerms: null })],
    ["empty", fields({ company: "A", defaultPaymentTerms: "" })],
    ["omitted", withoutTerms({ company: "A" })],
  ])("create stores %s payment terms as NULL", async (_label, payload) => {
    const r = await execute("create_contact", payload, ctxFor(db));
    expect(r.ok).toBe(true);
    expect((await row(idOf(r))).defaultPaymentTerms).toBeNull();
  });

  it.each([[0], ["0"]])(
    "create stores %j payment terms as 0",
    async (terms) => {
      const r = await execute(
        "create_contact",
        fields({ company: "A", defaultPaymentTerms: terms }),
        ctxFor(db),
      );
      expect(r.ok).toBe(true);
      expect((await row(idOf(r))).defaultPaymentTerms).toBe(0);
    },
  );

  it.each([[false], ["abc"]])(
    "create refuses %j payment terms",
    async (terms) => {
      const r = await execute(
        "create_contact",
        fields({ company: "A", defaultPaymentTerms: terms }),
        ctxFor(db),
      );
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(await db.select().from(contacts)).toHaveLength(0);
    },
  );

  it.each([
    [1.5, "number_not_whole"],
    ["1.5", "number_not_whole"],
    [366, "number_out_of_range"],
    [-1, "number_out_of_range"],
  ])("create refuses %j payment terms with %s", async (terms, code) => {
    const r = await execute(
      "create_contact",
      fields({ company: "A", defaultPaymentTerms: terms }),
      ctxFor(db),
    );
    expect(r).toMatchObject({
      ok: false,
      error: { issues: [{ path: "defaultPaymentTerms", message: code }] },
    });
  });

  it("shows the payment terms limits in the JSON schema", () => {
    const json = z.toJSONSchema(createContactSchema, {
      io: "input",
      unrepresentable: "any",
    }) as any;
    expect(json.properties.defaultPaymentTerms.anyOf[0]).toMatchObject({
      minimum: 0,
      maximum: 365,
      multipleOf: 1,
    });
  });

  const seedTerms = async () => {
    const id = await seed(ORG, "Acme");
    await db
      .update(contacts)
      .set({ defaultPaymentTerms: 30 })
      .where(eq(contacts.id, id));
    return id;
  };

  it("update clears payment terms on null", async () => {
    const id = await seedTerms();
    const r = await execute(
      "update_contact",
      { id, defaultPaymentTerms: null },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect((await row(id)).defaultPaymentTerms).toBeNull();
  });

  it("update refuses false payment terms and keeps 30", async () => {
    const id = await seedTerms();
    const r = await execute(
      "update_contact",
      { id, defaultPaymentTerms: false },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect((await row(id)).defaultPaymentTerms).toBe(30);
  });
});

describe("contact tax fields live in identifier rows", () => {
  beforeAll(async () => {
    await db
      .update(organisations)
      .set({ countryCode: "GR" })
      .where(eq(organisations.id, ORG));
  });
  const identifiers = (id: string) =>
    db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, id));
  const idOf = (r: unknown) => (r as { data: { id: string } }).data.id;

  it("create stores the bare tax ID with its country, the office and the registry number", async () => {
    const r = await execute(
      "create_contact",
      fields({
        company: "Acme",
        countryCode: "GR",
        vatNumber: " el 123 456 789 ",
        taxOffice: "Athens A",
        arGemi: "000111",
      }),
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const id = idOf(r);
    const ids = await identifiers(id);
    expect(
      ids.map((i) => [i.scheme, i.value, i.countryCode, i.authority]).sort(),
    ).toEqual([
      ["gr:gemi", "000111", null, null],
      ["vat", "123456789", "GR", "Athens A"],
    ]);
    expect(r.data).toMatchObject({
      vatNumber: "123456789",
      taxOffice: "Athens A",
      arGemi: "000111",
    });
  });

  it("create with a foreign prefix sets the contact's country from it", async () => {
    const r = await execute(
      "create_contact",
      fields({ company: "Berlin", vatNumber: "DE811111111" }),
      ctxFor(db),
    );
    const id = idOf(r);
    expect(await row(id)).toMatchObject({ countryCode: "DE" });
    expect(await identifiers(id)).toMatchObject([
      { value: "811111111", countryCode: "DE" },
    ]);
  });

  it("update changes the tax ID and clears it with an empty text", async () => {
    const id = idOf(
      await execute(
        "create_contact",
        fields({ company: "Acme", vatNumber: "123456789" }),
        ctxFor(db),
      ),
    );
    await execute(
      "update_contact",
      { id, vatNumber: "987654321", taxOffice: "Office B" },
      ctxFor(db),
    );
    expect(await taxOf(id)).toMatchObject({
      vatNumber: "987654321",
      taxOffice: "Office B",
    });
    await execute("update_contact", { id, vatNumber: "" }, ctxFor(db));
    expect((await taxOf(id)).vatNumber).toBeNull();
    expect((await identifiers(id)).map((i) => i.scheme)).toEqual([
      "gr:tax_office",
    ]);
  });

  it("a patch of another field keeps the tax ID and the registry number", async () => {
    const id = idOf(
      await execute(
        "create_contact",
        fields({
          company: "Keeps",
          vatNumber: "111222333",
          taxOffice: "Office",
          arGemi: "777",
        }),
        ctxFor(db),
      ),
    );
    await execute("update_contact", { id, phone: "5" }, ctxFor(db));
    expect(await taxOf(id)).toEqual({
      vatNumber: "111222333",
      taxOffice: "Office",
      arGemi: "777",
    });
    await execute("update_contact", { id, vatNumber: "" }, ctxFor(db));
    expect((await taxOf(id)).arGemi).toBe("777");
  });

  it("update uses only the identifiers of that contact", async () => {
    const a = await execute(
      "create_contact",
      fields({ company: "A", vatNumber: "111111111" }),
      ctxFor(db),
    );
    const idB = idOf(
      await execute("create_contact", fields({ company: "B" }), ctxFor(db)),
    );
    await execute(
      "update_contact",
      { id: idB, taxOffice: "Office" },
      ctxFor(db),
    );
    expect((await identifiers(idB)).map((i) => i.scheme)).toEqual([
      "gr:tax_office",
    ]);
    expect(await identifiers(idOf(a))).toHaveLength(1);
  });

  it("a tax office without a tax ID is kept, on create and on update", async () => {
    const id = idOf(
      await execute(
        "create_contact",
        fields({ company: "Office only", taxOffice: "Athens A" }),
        ctxFor(db),
      ),
    );
    expect(await taxOf(id)).toMatchObject({
      taxOffice: "Athens A",
      vatNumber: null,
    });
    await execute("update_contact", { id, city: "X" }, ctxFor(db));
    expect((await taxOf(id)).taxOffice).toBe("Athens A");
    await execute(
      "update_contact",
      { id, phone: "1", taxOffice: "Old B" },
      ctxFor(db),
    );
    expect((await taxOf(id)).taxOffice).toBe("Old B");
  });

  it("changing the country, and back, keeps the number and its country in step", async () => {
    const id = idOf(
      await execute(
        "create_contact",
        fields({ company: "Moves", countryCode: "GR", vatNumber: "123456789" }),
        ctxFor(db),
      ),
    );
    for (const [country, shown] of [
      ["CY", "CY123456789"],
      ["GR", "123456789"],
    ] as const) {
      await execute("update_contact", { id, countryCode: country }, ctxFor(db));
      expect(await identifiers(id)).toMatchObject([
        { value: "123456789", countryCode: country },
      ]);
      expect((await taxOf(id)).vatNumber).toBe(shown);
    }
  });

  it("a patch of the tax office keeps the country of a number the contact does not share", async () => {
    const id = idOf(
      await execute(
        "create_contact",
        fields({ company: "Abroad", vatNumber: "DE811111111" }),
        ctxFor(db),
      ),
    );
    await db
      .update(contacts)
      .set({ countryCode: null })
      .where(eq(contacts.id, id));
    await execute("update_contact", { id, taxOffice: "X" }, ctxFor(db));
    expect(await identifiers(id)).toMatchObject([
      { value: "811111111", countryCode: "DE" },
    ]);
    expect((await taxOf(id)).vatNumber).toBe("DE811111111");
  });

  it("update never touches another organisation's contact", async () => {
    const [other] = await db
      .insert(contacts)
      .values({ orgId: OTHER, displayName: "Theirs", company: "Theirs" })
      .returning({ id: contacts.id });
    const r = await execute(
      "update_contact",
      { id: other.id, vatNumber: "123456789" },
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await identifiers(other.id)).toEqual([]);
  });
});

describe("a tax ID with the organisation's country", () => {
  beforeAll(async () => {
    await db
      .update(organisations)
      .set({ countryCode: "GR" })
      .where(eq(organisations.id, ORG));
  });

  it("a patch of the tax ID alone keeps the stored country of the contact", async () => {
    const created = await execute(
      "create_contact",
      fields({ company: "Berlin", countryCode: "DE", vatNumber: "" }),
      ctxFor(db),
    );
    const id = idOf(created);
    await execute("update_contact", { id, vatNumber: "811111111" }, ctxFor(db));
    expect(await row(id)).toMatchObject({ countryCode: "DE" });
  });

  it("refuses a tax ID with a letter that is no look-alike, and writes nothing", async () => {
    const before = await db.select().from(contacts);
    const r = await execute(
      "create_contact",
      fields({ company: "Athens", vatNumber: "Δ123456789" }),
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(!r.ok && r.error.issues?.[0]?.path).toBe("vatNumber");
    expect(!r.ok && r.error.issues?.[0]?.message).toBe("tax_id_unreadable");
    expect(await db.select().from(contacts)).toHaveLength(before.length);
    const id = await seed(ORG, "Keeps");
    const u = await execute(
      "update_contact",
      { id, vatNumber: "12Δ45" },
      ctxFor(db),
    );
    expect(u).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it.each(["1", "D", " ", "DEU"])(
    "refuses the country code %j as invalid input, not an internal error",
    async (countryCode) => {
      const created = await execute(
        "create_contact",
        fields({ company: "Bad country", countryCode }),
        ctxFor(db),
      );
      expect(created).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
      const id = await seed(ORG, "Has a country");
      const updated = await execute(
        "update_contact",
        { id, countryCode },
        ctxFor(db),
      );
      expect(updated).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    },
  );

  it("a country written EL is stored as GR on the tax ID row", async () => {
    const id = idOf(
      await execute(
        "create_contact",
        fields({ company: "Athens", vatNumber: "123456789" }),
        ctxFor(db),
      ),
    );
    await execute("update_contact", { id, countryCode: "EL" }, ctxFor(db));
    const [vat] = await db
      .select()
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.contactId, id));
    expect(vat).toMatchObject({ value: "123456789", countryCode: "GR" });
  });

  it("refuses a tax ID that, with its country prefix, passes 50 characters", async () => {
    const r = await execute(
      "create_contact",
      fields({
        company: "Long",
        countryCode: "DE",
        vatNumber: "1".repeat(50),
      }),
      ctxFor(db),
    );
    expect(r).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(!r.ok && r.error.issues?.[0]?.path).toBe("vatNumber");
    expect(!r.ok && r.error.issues?.[0]?.message).toBe("tax_id_too_long");
    const fits = await execute(
      "create_contact",
      fields({
        company: "Fits",
        countryCode: "DE",
        vatNumber: "1".repeat(48),
      }),
      ctxFor(db),
    );
    expect(fits.ok).toBe(true);
  });

  it("reads look-alike Greek capitals as the Latin letters", async () => {
    const r = await execute(
      "create_contact",
      fields({ company: "Brussels", vatNumber: "ΒΕ0123456789" }),
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect(await row(idOf(r))).toMatchObject({ countryCode: "BE" });
  });
});
