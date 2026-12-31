import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase, testOrg } from "../test-utils";
import { accountantPackages, organisations, users } from "../schema/index";

describe("accountant_package schema", () => {
  it("links to the org and the creating user", () => {
    const targets = getTableConfig(accountantPackages).foreignKeys.map((fk) => [
      fk.reference().columns[0].name,
      getTableName(fk.reference().foreignTable),
    ]);
    expect(targets).toEqual([
      ["org_id", "organisation"],
      ["created_by", "user"],
    ]);
  });

  describe("with a database", () => {
    let db: TestDatabase;
    let teardown: () => Promise<void>;
    let orgA: string;
    let orgB: string;

    beforeAll(async () => {
      const ctx = await createTestDb();
      db = ctx.db;
      teardown = ctx.teardown;
      await db
        .insert(users)
        .values({ id: "u1", email: "u1@example.test", name: "U" });
      const orgs = await db
        .insert(organisations)
        .values([
          testOrg({ name: "A", slug: "pkg-schema-a" }),
          testOrg({ name: "B", slug: "pkg-schema-b" }),
        ])
        .returning();
      orgA = orgs[0].id;
      orgB = orgs[1].id;
    });

    afterAll(async () => {
      await teardown();
    });

    const values = (orgId: string, extra = {}) => ({
      orgId,
      createdBy: "u1",
      period: "2026-03",
      ...extra,
    });

    it("scopes rows by org", async () => {
      await db
        .insert(accountantPackages)
        .values(values(orgA, { period: "2026-01" }));
      await db
        .insert(accountantPackages)
        .values(values(orgB, { period: "2026-01" }));
      const rows = await db
        .select()
        .from(accountantPackages)
        .where(
          and(
            eq(accountantPackages.orgId, orgA),
            eq(accountantPackages.period, "2026-01"),
          ),
        );
      expect(rows).toHaveLength(1);
      expect(rows[0].orgId).toBe(orgA);
      expect(rows[0].status).toBe("building");
      expect(rows[0].shareAccessCount).toBe(0);
    });

    it("allows only one building row per org and month", async () => {
      await db.insert(accountantPackages).values(values(orgA));
      await expect(
        db.insert(accountantPackages).values(values(orgA)),
      ).rejects.toThrow();
      await db
        .insert(accountantPackages)
        .values(values(orgA, { status: "ready" }));
    });

    it("keeps the package when its creator is deleted", async () => {
      await db
        .insert(users)
        .values({ id: "u-gone", email: "gone@example.test", name: "G" });
      const [row] = await db
        .insert(accountantPackages)
        .values({
          orgId: orgA,
          createdBy: "u-gone",
          period: "2026-09",
          status: "ready",
        })
        .returning();
      await db.delete(users).where(eq(users.id, "u-gone"));
      const [after] = await db
        .select()
        .from(accountantPackages)
        .where(eq(accountantPackages.id, row.id));
      expect(after.createdBy).toBeNull();
    });

    it("keeps share tokens unique when set", async () => {
      const hash = "a".repeat(64);
      await db.insert(accountantPackages).values(
        values(orgA, {
          period: "2026-07",
          status: "ready",
          shareTokenHash: hash,
          sharePasswordHash: "scrypt-hash",
        }),
      );
      await expect(
        db.insert(accountantPackages).values(
          values(orgB, {
            period: "2026-07",
            status: "ready",
            shareTokenHash: hash,
            sharePasswordHash: "scrypt-hash",
          }),
        ),
      ).rejects.toThrow();
    });

    it("needs a token hash and a password hash together or neither", async () => {
      await expect(
        db.insert(accountantPackages).values(
          values(orgA, {
            period: "2026-08",
            shareTokenHash: "b".repeat(64),
          }),
        ),
      ).rejects.toThrow();
      await expect(
        db.insert(accountantPackages).values(
          values(orgA, {
            period: "2026-08",
            sharePasswordHash: "scrypt-hash",
          }),
        ),
      ).rejects.toThrow();
    });
  });
});
