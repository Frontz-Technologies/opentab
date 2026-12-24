import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  aiSettings,
  contacts,
  countryIntegrationCredentials,
  expenseAttachments,
  expenseCategories,
  invoiceAttachments,
  invoiceSequences,
  invoices,
  jobOutbox,
  organisations,
  orgMemberships,
  userPreferences,
  users,
} from "@opentab/db/schema";
import { seedExpense } from "./helpers/documents-fixtures";
import { DEMO_ORG } from "../lib/demo/data-pool";

vi.mock("@/lib/db", () => ({ db: {} }));

import { resetDemoOrg } from "../lib/demo/reset";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("resetting the demo organisation", () => {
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
      .values({ name: "x", slug: "demo-reset", isDemo: true })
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
    const expense = await seedExpense(db, orgId);
    await db.insert(expenseAttachments).values({
      expenseId: expense.id,
      filePath: `${orgId}/expenses/${expense.id}/a.pdf`,
      fileName: "a.pdf",
      mimeType: "application/pdf",
      fileSize: 10,
      fileHash: "a".repeat(64),
    });
    const [invoice] = await db.select().from(invoices).limit(1);
    if (invoice) {
      await db.insert(invoiceAttachments).values({
        invoiceId: invoice.id,
        filePath: `${orgId}/invoices/${invoice.id}/b.pdf`,
        fileName: "b.pdf",
        mimeType: "application/pdf",
        fileSize: 10,
        fileHash: "b".repeat(64),
      });
    }
    await db.delete(jobOutbox);

    await resetDemoOrg(db as never, orgId);

    const queued = (await db.select().from(jobOutbox)).filter(
      (r) => r.queue === "delete-expense-files",
    );
    const paths = queued.flatMap(
      (r) => (r.payload as { filePaths: string[] }).filePaths,
    );
    expect(paths).toContain(`${orgId}/expenses/${expense.id}/a.pdf`);
    expect(queued.every((r) => r.orgId === orgId)).toBe(true);
  });

  it("removes the temp uploads and import files", async () => {
    const uploads = mkdtempSync(join(tmpdir(), "reset-uploads-"));
    vi.stubEnv("UPLOADS_DIR", uploads);
    try {
      for (const rel of [
        "expenses/tmp/a.pdf",
        "imports/tmp/b.csv",
        "expenses/keep/c.pdf",
      ]) {
        const path = join(uploads, orgId, rel);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "x");
      }
      await resetDemoOrg(db as never, orgId);
      expect(existsSync(join(uploads, orgId, "expenses/tmp/a.pdf"))).toBe(
        false,
      );
      expect(existsSync(join(uploads, orgId, "imports/tmp/b.csv"))).toBe(false);
      expect(existsSync(join(uploads, orgId, "expenses/keep/c.pdf"))).toBe(
        true,
      );
    } finally {
      vi.unstubAllEnvs();
      rmSync(uploads, { recursive: true, force: true });
    }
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
          if (table !== invoiceSequences) return real;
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
