import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  countryIntegrationCredentials,
  inboxItems,
  INBOX_ITEM_STATUS,
  jobOutbox,
} from "@opentab/db/schema";
import { sql } from "drizzle-orm";
import { seedOrg } from "../helpers/documents-fixtures";
import { seedOrg as seedTenant } from "../helpers/tenant-fixture";
import { seedMailboxAccount } from "../helpers/mailbox-sync";
import { systemRoleDb } from "../helpers/system-role-db";
import { seedFile } from "../helpers/documents-fixtures";
import { seedBill } from "../helpers/purchase-view";
import { seedOrgWithUser } from "../helpers/accountant-package-fixture";
import { seedReadyPackage } from "../helpers/share-fixture";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
// Every lookup runs as opentab_system, so a grant it lacks fails here.
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
}));

import { system } from "@/lib/tenancy/system";

let teardown: () => Promise<void> | void;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
beforeEach(async () => {
  await dbHolder.current.delete(jobOutbox);
});
afterAll(async () => {
  await teardown?.();
});

const outboxRow = async (name: string) => {
  const db = dbHolder.current;
  const orgId = await seedOrg(db, name);
  await db.insert(jobOutbox).values({ orgId, queue: "q", payload: {} });
  return orgId;
};

describe("system lookups", () => {
  it("are named statements: none hands out a database handle", () => {
    expect(Object.keys(system).sort()).toEqual([
      "activeIntegrationCredentials",
      "claimDueOutboxRows",
      "deleteOutboxRow",
      "enabledMailboxes",
      "markOutboxRowFailed",
      "orgsWithDuePdfs",
      "orgsWithFiles",
      "orgsWithPackages",
      "purgeIdempotencyKeys",
      "purgeProposals",
    ]);
  });

  it("orgsWithPackages returns each organisation that has a package once", async () => {
    const db = dbHolder.current;
    const a = await seedOrgWithUser(db, "sys-packages");
    const b = await seedOrgWithUser(db, "sys-no-packages");
    await seedReadyPackage(db, a);
    await seedReadyPackage(db, a);

    const orgs = await system.orgsWithPackages();

    expect(orgs.filter((id) => id === a.orgId)).toHaveLength(1);
    expect(orgs).not.toContain(b.orgId);
  });

  it("orgsWithFiles returns each organisation that has a file once", async () => {
    const db = dbHolder.current;
    const orgId = await seedOrg(db, "sys-files");
    await seedOrg(db, "sys-no-files");
    await seedFile(db, orgId);
    await seedFile(db, orgId);
    expect(await system.orgsWithFiles()).toEqual([orgId]);
  });

  it("orgsWithDuePdfs returns each organisation that has a record due, once", async () => {
    const db = dbHolder.current;
    const due = await seedOrg(db, "sys-pdf-due");
    const later = await seedOrg(db, "sys-pdf-later");
    const row = (orgId: string, pdfNextAttemptAt: Date | null) => ({
      orgId,
      kind: "bill" as const,
      direction: "purchase" as const,
      source: "mydata_received" as const,
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: null as string | null,
      pdfNextAttemptAt,
    });
    const bills = [
      await seedBill(db, due),
      await seedBill(db, due),
      await seedBill(db, later),
    ];
    await db.insert(inboxItems).values([
      { ...row(due, null), documentId: bills[0].id },
      { ...row(due, null), documentId: bills[1].id },
      { ...row(later, new Date(Date.now() + 60_000)), documentId: bills[2].id },
    ]);
    expect(await system.orgsWithDuePdfs(new Date())).toEqual([due]);
  });

  it("enabledMailboxes returns the routing keys of enabled mailboxes only", async () => {
    const db = dbHolder.current;
    const on = await seedOrg(db, "sys-on");
    const off = await seedOrg(db, "sys-off");
    const mailbox = await seedMailboxAccount(db, on, { enabled: true });
    await seedMailboxAccount(db, off, { enabled: false });
    const rows = await system.enabledMailboxes();
    expect(rows).toEqual([{ orgId: on, id: mailbox.id }]);
    expect(Object.keys(rows[0]).sort()).toEqual(["id", "orgId"]);
  });

  it("activeIntegrationCredentials returns org, country and kind of active credentials only", async () => {
    const db = dbHolder.current;
    const on = await seedOrg(db, "sys-cred-on");
    const off = await seedOrg(db, "sys-cred-off");
    const row = (orgId: string, kind: string, isActive: boolean) => ({
      orgId,
      countryCode: "GR",
      kind,
      isActive,
      configJson: { secret: "never-read" },
    });
    await db
      .insert(countryIntegrationCredentials)
      .values([row(on, "mydata", true), row(off, "mydata", false)]);
    const rows = await system.activeIntegrationCredentials();
    expect(rows).toEqual([{ orgId: on, countryCode: "GR", kind: "mydata" }]);
    expect(Object.keys(rows[0]).sort()).toEqual([
      "countryCode",
      "kind",
      "orgId",
    ]);
    await expect(system.activeIntegrationCredentials(off)).resolves.toEqual([]);
    await expect(system.activeIntegrationCredentials(on)).resolves.toEqual(
      rows,
    );
  });

  it("claimDueOutboxRows claims a due row and counts the attempt", async () => {
    const org = await outboxRow("sys-claim");
    const rows = await system.claimDueOutboxRows(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].orgId).toBe(org);
    expect(rows[0].attempts).toBe(1);
  });

  it("deleteOutboxRow removes the row", async () => {
    await outboxRow("sys-delete");
    const [row] = await system.claimDueOutboxRows(10);
    await system.deleteOutboxRow(row);
    expect(await dbHolder.current.select().from(jobOutbox)).toHaveLength(0);
  });

  it("markOutboxRowFailed records the error and gives up on request", async () => {
    await outboxRow("sys-fail");
    const [row] = await system.claimDueOutboxRows(10);
    await system.markOutboxRowFailed(row, "boom", true);
    const [stored] = await dbHolder.current.select().from(jobOutbox);
    expect(stored.lastError).toBe("boom");
    expect(stored.failedAt).not.toBeNull();
  });

  it("purgeIdempotencyKeys deletes keys older than 24 hours and counts them", async () => {
    const db = dbHolder.current;
    const { orgId, userId } = await seedTenant(db, "sys-purge");
    await db.execute(sql`delete from idempotency_key`);
    await db.execute(sql`insert into idempotency_key (org_id, user_id, key, capability, input_hash, created_at) values
      (${orgId}, ${userId}, 'old', 'c', 'h', now() - interval '24 hours 1 minute'),
      (${orgId}, ${userId}, 'older', 'c', 'h', now() - interval '3 days'),
      (${orgId}, ${userId}, 'young', 'c', 'h', now() - interval '23 hours 59 minutes')`);
    expect(await system.purgeIdempotencyKeys()).toBe(2);
    const left = await db.execute(sql`select key from idempotency_key`);
    expect(left.rows.map((r) => r.key)).toEqual(["young"]);
    expect(await system.purgeIdempotencyKeys()).toBe(0);
  });
  it("purgeProposals deletes 30 days after the decision, or after expiry when none came", async () => {
    const db = dbHolder.current;
    const { orgId, userId } = await seedTenant(db, "sys-purge-proposals");
    await db.execute(sql`delete from proposal`);
    await db.execute(sql`insert into proposal (org_id, user_id, channel, actor_kind, capability, mcp_client_id, input, diff, status, decided_at, expires_at) values
      (${orgId}, ${userId}, 'mcp', 'mcp_client', 'old-done', 'client-1', '{}', '{}', 'done', now() - interval '30 days 1 minute', now() + interval '1 day'),
      (${orgId}, ${userId}, 'mcp', 'mcp_client', 'young-done', 'client-1', '{}', '{}', 'done', now() - interval '29 days', now() - interval '29 days'),
      (${orgId}, ${userId}, 'mcp', 'mcp_client', 'old-rejected', 'client-1', '{}', '{}', 'rejected', now() - interval '40 days', now() - interval '40 days'),
      (${orgId}, ${userId}, 'mcp', 'mcp_client', 'old-pending', 'client-1', '{}', '{}', 'pending', null, now() - interval '31 days'),
      (${orgId}, ${userId}, 'mcp', 'mcp_client', 'open-pending', 'client-1', '{}', '{}', 'pending', null, now() + interval '7 days'),
      (${orgId}, ${userId}, 'mcp', 'mcp_client', 'expired-recently', 'client-1', '{}', '{}', 'pending', null, now() - interval '2 days')`);
    expect(await system.purgeProposals()).toBe(3);
    const left = await db.execute(
      sql`select capability from proposal order by 1`,
    );
    expect(left.rows.map((r) => r.capability)).toEqual([
      "expired-recently",
      "open-pending",
      "young-done",
    ]);
    expect(await system.purgeProposals()).toBe(0);
  });
});
