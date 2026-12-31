import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  activities,
  aiSettings,
  contacts,
  countryIntegrationCredentials,
  expenseCategories,
  jobOutbox,
  organisations,
  orgMemberships,
  userPreferences,
  users,
  documents,
  files,
  documentAttachments,
} from "@opentab/db/schema";
import { seedBill } from "./helpers/purchase-view";
import { DEMO_ORG } from "../lib/demo/data-pool";

const outage = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/storage", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/storage")>();
  return {
    ...real,
    listOrgObjects: async (orgId: string) => {
      if (outage.on) throw new Error("storage down");
      return real.listOrgObjects(orgId);
    },
  };
});

import { removeFilesBefore, resetDemoOrg } from "../lib/demo/reset";
import { claimFile } from "../lib/files";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

// Every reset fills the whole demo account through the books: seconds on a busy CI machine.
describe("resetting the demo organisation", { timeout: 30_000 }, () => {
  let teardown: () => Promise<void>;
  let db: TestDb;
  let orgId: string;
  const userId = "demo-reset-user";

  async function org() {
    return (
      await db.select().from(organisations).where(eq(organisations.id, orgId))
    )[0]!;
  }

  /** The demo as changed by a visitor: every setting moved, files and keys added. */
  async function messUp(database: TestDb = db) {
    await database
      .update(organisations)
      .set({
        name: "Somebody Else",
        taxId: "X1",
        taxAuthority: "Y",
        countryCode: "DE",
        defaultCurrency: "USD",
        addressLine1: "Elsewhere 1",
        addressLine2: "Floor 2",
        city: "Berlin",
        postalCode: "10115",
        region: "BE",
        phone: "+49 1",
        email: "x@example.com",
        logoUrl: "https://example.com/logo.png",
        fiscalYearStart: 7,
        vatRegistered: false,
        taxSettings: { regime: "other" },
        setupCompletedSteps: ["company"],
      })
      .where(eq(organisations.id, orgId));
    await database
      .update(userPreferences)
      .set({ theme: "light", locale: "el" })
      .where(eq(userPreferences.userId, userId));
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
    await db.insert(users).values({
      id: userId,
      email: "demo-reset@example.com",
      name: "Demo",
      isDemo: true,
    });
    const [row] = await db
      .insert(organisations)
      .values(testOrg({ name: "x", slug: "demo-reset", isDemo: true }))
      .returning();
    orgId = row!.id;
    await db.insert(orgMemberships).values({ userId, orgId, role: "owner" });
    await db
      .insert(userPreferences)
      .values({ userId, theme: "dark", locale: "en" });
  });
  afterAll(async () => teardown());

  it("restores the company profile, the preferences and the stored keys", async () => {
    await messUp();
    await db
      .insert(aiSettings)
      .values({ orgId, enabled: true, apiKeyEncrypted: "k", apiKeyIv: "iv" });
    await db.insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: { secret: "x" },
    });

    await resetDemoOrg(db as never, orgId);

    expect(await org()).toMatchObject({
      name: DEMO_ORG.name,
      taxId: DEMO_ORG.taxId,
      taxAuthority: DEMO_ORG.taxAuthority,
      countryCode: DEMO_ORG.countryCode,
      defaultCurrency: DEMO_ORG.defaultCurrency,
      addressLine1: DEMO_ORG.addressLine1,
      addressLine2: null,
      city: DEMO_ORG.city,
      postalCode: DEMO_ORG.postalCode,
      region: DEMO_ORG.region,
      phone: DEMO_ORG.phone,
      email: null,
      logoUrl: null,
      fiscalYearStart: 1,
      vatRegistered: null,
      taxSettings: null,
      setupCompletedSteps: [],
      isDemo: true,
    });
    expect(
      await db
        .select()
        .from(userPreferences)
        .where(eq(userPreferences.userId, userId)),
    ).toEqual([]);
    expect(await db.select().from(aiSettings)).toEqual([]);
    expect(await db.select().from(countryIntegrationCredentials)).toEqual([]);
  });

  it("brings the expense categories back as they were", async () => {
    const before = (
      await db
        .select()
        .from(expenseCategories)
        .where(eq(expenseCategories.orgId, orgId))
    )
      .map((c) => `${c.code}:${c.name}:${c.active}`)
      .sort();
    expect(before.length).toBeGreaterThan(0);
    const [first] = await db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.orgId, orgId))
      .limit(2);
    await db
      .update(expenseCategories)
      .set({ active: false, name: "Renamed" })
      .where(eq(expenseCategories.id, first!.id));
    await db.insert(expenseCategories).values({
      orgId,
      groupCode: first!.groupCode,
      code: "mine",
      name: "Mine",
    });

    await resetDemoOrg(db as never, orgId);

    const after = (
      await db
        .select()
        .from(expenseCategories)
        .where(eq(expenseCategories.orgId, orgId))
    )
      .map((c) => `${c.code}:${c.name}:${c.active}`)
      .sort();
    expect(after).toEqual(before);
  });

  it("queues the files of the attachments it deletes", async () => {
    const bill = await seedBill(db, orgId);
    const billKey = `${orgId}/expenses/${bill.id}/a.pdf`;
    const [receipt] = await db
      .insert(files)
      .values({
        storedAt: new Date(),
        orgId,
        storageKey: billKey,
        sha256: "a".repeat(64),
        mimeType: "application/pdf",
        size: 10,
        originalName: "a.pdf",
      })
      .returning();
    await db.insert(documentAttachments).values({
      orgId,
      documentId: bill.id,
      fileId: receipt.id,
      provenance: "original",
    });
    const [invoice] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.kind, "invoice")))
      .limit(1);
    const storageKey = `${orgId}/invoices/${invoice.id}/b.pdf`;
    const [file] = await db
      .insert(files)
      .values({
        storedAt: new Date(),
        orgId,
        storageKey,
        sha256: "b".repeat(64),
        mimeType: "application/pdf",
        size: 10,
        originalName: "b.pdf",
      })
      .returning();
    await db.insert(documentAttachments).values({
      orgId,
      documentId: invoice.id,
      fileId: file.id,
      provenance: "original",
    });
    await db.delete(jobOutbox);

    await resetDemoOrg(db as never, orgId);

    const queued = (await db.select().from(jobOutbox)).filter(
      (r) => r.queue === "delete-stored-files",
    );
    const paths = queued.flatMap(
      (r) => (r.payload as { filePaths: string[] }).filePaths,
    );
    expect(paths).toContain(billKey);
    expect(paths).toContain(storageKey);
    expect(queued.every((r) => r.orgId === orgId)).toBe(true);
  });

  it("gives an upload after a reset another key than before", async () => {
    const facts = {
      sha256: "c".repeat(64),
      size: 10,
      mime: "application/pdf",
      ext: "pdf",
      name: "c.pdf",
    };
    const before = await claimFile(db as never, orgId, facts);

    await resetDemoOrg(db as never, orgId);

    const after = await claimFile(db as never, orgId, facts);
    expect(after.storageKey).not.toBe(before.storageKey);
  });

  describe("the stored files, removed after the commit", () => {
    let uploads: string;
    const put = (rel: string, age: "old" | "new") => {
      const path = join(uploads, orgId, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "x");
      const when = new Date(Date.now() + (age === "old" ? -60_000 : 60_000));
      utimesSync(path, when, when);
      return path;
    };
    beforeEach(() => {
      uploads = mkdtempSync(join(tmpdir(), "reset-uploads-"));
      vi.stubEnv("UPLOADS_DIR", uploads);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(uploads, { recursive: true, force: true });
    });

    it("removes every older object: temp, import and files without a row", async () => {
      const old = [
        put("expenses/tmp/a.pdf", "old"),
        put("imports/tmp/b.csv", "old"),
        put("expenses/e1/c.pdf", "old"),
        put("sources/d.pdf", "old"),
      ];
      const fresh = put("expenses/tmp/new.pdf", "new");
      await removeFilesBefore(orgId, new Date());
      for (const path of old) expect(existsSync(path), path).toBe(false);
      expect(existsSync(fresh)).toBe(true);
    });

    it("is not made to fail by a storage outage", async () => {
      outage.on = true;
      try {
        await expect(
          removeFilesBefore(orgId, new Date()),
        ).resolves.toBeUndefined();
      } finally {
        outage.on = false;
      }
    });
  });

  it("clears what visitors did from the activity list, and leaves only the sample's rows", async () => {
    const rows = async () =>
      db.select().from(activities).where(eq(activities.orgId, orgId));
    await resetDemoOrg(db as never, orgId);
    const sample = (await rows()).length;
    await db.insert(activities).values({
      orgId,
      entityType: "invoice",
      entityId: randomUUID(),
      userId,
      type: "visitor_made",
    });

    await resetDemoOrg(db as never, orgId);

    const after = await rows();
    expect(after.some((r) => r.type === "visitor_made")).toBe(false);
    expect(after.length, "the list does not grow with every reset").toBe(
      sample,
    );
  });

  it("is not made to fail by a contact that appears while it runs", async () => {
    await messUp();
    // Another session commits a contact once the old data is cleared.
    let appeared = false;
    const watched = new Proxy(db, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop !== "delete") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (table: unknown) => {
          const real = target.delete(table as never);
          if (table !== countryIntegrationCredentials) return real;
          return {
            where: async (condition: never) => {
              await real.where(condition);
              appeared = true;
              await target.insert(contacts).values({
                orgId,
                company: "Walk-in",
                displayName: "Walk-in",
              });
            },
          };
        };
      },
    }) as TestDb;

    await expect(
      resetDemoOrg(watched as never, orgId),
    ).resolves.toBeUndefined();
    expect(appeared).toBe(true);
  });
});
