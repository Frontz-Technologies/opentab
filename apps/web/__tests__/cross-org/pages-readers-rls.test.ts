import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { listContacts, readContact, recentContacts } from "@/lib/contacts";
import { enabledIntegrations } from "@/lib/country";
import { listExpenseCategories } from "@/lib/expenses/categories";
import { ensureCategoriesSeeded } from "@/lib/expenses/category-seed";
import { seedOrgWithUser } from "../helpers/accountant-package-fixture";
import { insertContact } from "../helpers/contact-tax";
import { orgScope } from "../helpers/org-scope";

// The page readers, named for organisation A inside B's scope: only row-level
// security can hide A's rows there.

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: string;
let b: string;
let contactId: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = (await seedOrgWithUser(db, "pages-a")).orgId;
  b = (await seedOrgWithUser(db, "pages-b")).orgId;
  contactId = (
    await insertContact(db, { orgId: a, displayName: "A GmbH", type: "client" })
  ).id;
  await ensureCategoriesSeeded(a, "GR", db);
  await db.insert(countryIntegrationCredentials).values({
    orgId: a,
    countryCode: "GR",
    kind: "mydata",
    configJson: {},
    isActive: true,
  });
});
afterAll(async () => teardown());

const read = (orgId: string) =>
  orgScope(
    db,
    orgId,
  )(async (tx) => ({
    list: await listContacts(tx, a, { limit: 10, offset: 0 }),
    recent: await recentContacts(tx, a, 3),
    contact: await readContact(tx, a, contactId),
    categories: await listExpenseCategories(tx, a),
    integrations: await enabledIntegrations(tx, { id: a, countryCode: "GR" }),
  }));

describe("page readers under row-level security", () => {
  it("shows the organisation its own contact, categories and integration", async () => {
    const own = await read(a);
    expect(own.list.contacts.map((c) => c.id)).toContain(contactId);
    expect(own.recent.map((c) => c.id)).toContain(contactId);
    expect(own.contact?.displayName).toBe("A GmbH");
    expect(own.categories.length).toBeGreaterThan(0);
    expect(own.integrations.map((i) => i.kind)).toEqual(["mydata"]);
  });

  it("hides them from another organisation's scope", async () => {
    expect(await read(b)).toEqual({
      list: { contacts: [], total: 0 },
      recent: [],
      contact: null,
      categories: [],
      integrations: [],
    });
  });
});
