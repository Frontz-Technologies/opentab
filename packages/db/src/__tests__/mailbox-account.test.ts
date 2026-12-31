import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase, testOrg } from "../test-utils";
import { organisations, mailboxAccounts } from "../schema/index";

const account = (orgId: string) => ({
  orgId,
  preset: "custom",
  host: "imap.example.com",
  port: 993,
  security: "tls",
  username: "user@example.com",
  passwordEncrypted: "iv:tag:data",
});

describe("mailbox_account schema", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;

  beforeAll(async () => {
    const result = await createTestDb();
    db = result.db;
    teardown = result.teardown;
    const [orgA] = await db
      .insert(organisations)
      .values(testOrg({ name: "Org A", slug: "org-a" }))
      .returning();
    const [orgB] = await db
      .insert(organisations)
      .values(testOrg({ name: "Org B", slug: "org-b" }))
      .returning();
    orgAId = orgA.id;
    orgBId = orgB.id;
  });

  afterAll(async () => {
    await teardown();
  });

  it("belongs to an org (foreign key resolves)", () => {
    const targets = getTableConfig(mailboxAccounts).foreignKeys.map((fk) => [
      fk.reference().columns[0].name,
      getTableName(fk.reference().foreignTable),
    ]);
    expect(targets).toEqual([["org_id", "organisation"]]);
  });

  it("rejects a second mailbox for the same org, allows one for another org", async () => {
    await db.insert(mailboxAccounts).values(account(orgAId));
    await expect(
      db.insert(mailboxAccounts).values(account(orgAId)),
    ).rejects.toThrow();
    await expect(
      db.insert(mailboxAccounts).values(account(orgBId)),
    ).resolves.toBeDefined();
  });

  it("applies defaults", async () => {
    const [row] = await db
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgAId));
    expect(row.folder).toBe("INBOX");
    expect(row.enabled).toBe(true);
    expect(row.maxAgeDays).toBe(60);
    expect(row.lastTestedAt).toBeNull();
  });

  it("scoped reads and updates isolate by org", async () => {
    const [rowB] = await db
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgBId));
    const scopedA = await db
      .select()
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgAId));
    expect(scopedA).toHaveLength(1);
    expect(scopedA[0].id).not.toBe(rowB.id);

    const updated = await db
      .update(mailboxAccounts)
      .set({ enabled: false })
      .where(
        and(eq(mailboxAccounts.id, rowB.id), eq(mailboxAccounts.orgId, orgAId)),
      )
      .returning();
    expect(updated).toHaveLength(0);
  });
});
