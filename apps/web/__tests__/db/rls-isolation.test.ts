import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  seedOrg,
  seedProposal,
  type SeededOrg,
} from "../helpers/tenant-fixture";

type Executor = Pick<TestDatabase, "execute">;

const FIXTURE_TABLES = [
  "accountant_package",
  "activities",
  "ai_chat_thread",
  "ai_settings",
  "ai_usage",
  "audit_event",
  "connector_sync_state",
  "contact",
  "contact_identifier",
  "country_integration_credential",
  "country_integration_submission",
  "credit_note",
  "document",
  "document_attachment",
  "document_flag",
  "document_line",
  "document_line_tax",
  "document_link",
  "document_series",
  "expense",
  "expense_category",
  "file",
  "fiscal_period",
  "idempotency_key",
  "inbound_document",
  "invoice",
  "invoice_number_sequence",
  "job_outbox",
  "mailbox_account",
  "org_membership",
  "payment",
  "payment_allocation",
  "product",
  "proposal",
  "quote",
];

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: SeededOrg;
let b: SeededOrg;
let orgTables: string[] = [];

/** One transaction as the app role with the given context, like the app's own scope. */
function inContext<T>(
  ctx: { orgId?: string; userId?: string },
  fn: (tx: Executor) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${ctx.orgId ?? ""}, true), set_config('app.user_id', ${ctx.userId ?? ""}, true)`,
    );
    await tx.execute(sql`set local role opentab_app`);
    return fn(tx);
  });
}

async function count(ex: Executor, table: string, where = ""): Promise<number> {
  const res = await ex.execute(
    sql.raw(`select count(*)::int as n from "${table}" ${where}`),
  );
  return Number(res.rows[0]?.n ?? 0);
}

/** Tables on which opentab_app holds no DELETE right (packages/db/scripts/access.mjs). */
const NO_DELETE_RIGHT = new Set(["audit_event", "idempotency_key"]);

/** True when the statement is refused by row-level security (SQLSTATE 42501). */
async function deniedByRls(run: Promise<unknown>): Promise<boolean> {
  try {
    await run;
    return false;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return (
      e.code === "42501" ||
      e.cause?.code === "42501" ||
      /row-level security/.test(String((err as Error).message))
    );
  }
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = await seedOrg(db, "a");
  b = await seedOrg(db, "b");
  await seedProposal(db, a);
  await seedProposal(db, b);
  const res = await db.execute(
    sql`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'org_id' order by 1`,
  );
  orgTables = res.rows.map((r) => r.table_name as string);
});

afterAll(async () => {
  await teardown();
});

describe("row-level security isolation", () => {
  it("every org table has a fixture row", () => {
    const missing = orgTables.filter((t) => !FIXTURE_TABLES.includes(t));
    expect(missing, `no fixture row for: ${missing.join(", ")}`).toEqual([]);
  });

  it("organisation and org_membership refuse a query outside any scope", async () => {
    for (const table of ["organisation", "org_membership"]) {
      for (const stmt of [
        `select * from "${table}"`,
        `update "${table}" set id = id`,
        `delete from "${table}"`,
      ]) {
        expect(
          await sqlState(asApp((tx) => tx.execute(sql.raw(stmt)))),
          `${table}: ${stmt}`,
        ).toBe("22P02");
      }
    }
  });

  it("the owner and a role that skips row-level security still read outside a scope", async () => {
    expect(await count(db, "contact")).toBeGreaterThanOrEqual(1);
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local role opentab_system`);
      expect(
        await count(tx, "country_integration_credential"),
      ).toBeGreaterThanOrEqual(0);
    });
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local role opentab_backup`);
      expect(await count(tx, "contact")).toBeGreaterThanOrEqual(1);
      expect(await count(tx, "organisation")).toBeGreaterThanOrEqual(2);
    });
  });

  it("an owner view and a SECURITY DEFINER function answer outside a scope", async () => {
    await db.execute(
      sql`create view tmp_contact_view as select id, org_id from contact`,
    );
    try {
      await db.execute(sql`grant select on tmp_contact_view to opentab_app`);
      expect(
        await asApp((tx) => count(tx, "tmp_contact_view")),
      ).toBeGreaterThanOrEqual(1);
    } finally {
      await db.execute(sql`drop view tmp_contact_view`);
    }
    const rows = await asApp((tx) =>
      tx.execute(sql`select * from resolve_share_package('none')`),
    );
    expect(rows.rows).toEqual([]);
  });

  it("an update of a row of another org fails the same way outside a scope", async () => {
    expect(
      await sqlState(
        asApp((tx) =>
          tx.execute(
            sql`update contact set display_name = 'x' where org_id = ${a.orgId}`,
          ),
        ),
      ),
    ).toBeOneOf(["42704", "22P02"]);
  });

  /** One transaction as the app role with NO app.* setting at all. */
  function asApp<T>(fn: (tx: Executor) => Promise<T>): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`set local role opentab_app`);
      return fn(tx);
    });
  }

  async function sqlState(promise: Promise<unknown>): Promise<string | null> {
    try {
      await promise;
      return null;
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      return e.code ?? e.cause?.code ?? null;
    }
  }

  it("opentab_app outside any scope cannot read or write any org table", async () => {
    for (const table of orgTables) {
      for (const stmt of [
        `select * from "${table}"`,
        `insert into "${table}" default values`,
        `update "${table}" set org_id = org_id`,
        `delete from "${table}"`,
      ]) {
        expect(
          await sqlState(asApp((tx) => tx.execute(sql.raw(stmt)))),
          `${table}: ${stmt}`,
        ).toBeOneOf(["42704", "22P02"]);
      }
    }
  });

  it("a finished scope leaves an empty setting that breaks the policy", async () => {
    await inContext({ orgId: a.orgId }, async () => {});
    for (const table of orgTables) {
      for (const stmt of [
        `select * from "${table}"`,
        `update "${table}" set org_id = org_id`,
        `delete from "${table}"`,
      ]) {
        expect(
          await sqlState(asApp((tx) => tx.execute(sql.raw(stmt)))),
          `${table}: ${stmt}`,
        ).toBe("22P02");
      }
    }
  });

  it("an empty table with the policy still refuses the app role", async () => {
    try {
      await db.execute(sql`create table tmp_empty (org_id uuid)`);
      await db.execute(sql`alter table tmp_empty enable row level security`);
      await db.execute(
        sql`create index tmp_empty_org_id_idx on tmp_empty (org_id)`,
      );
      await db.execute(
        sql`create policy org_isolation on tmp_empty for all using (org_id = current_setting('app.org_id')::uuid) with check (org_id = current_setting('app.org_id')::uuid)`,
      );
      await db.execute(sql`grant select on tmp_empty to opentab_app`);
      expect(
        await sqlState(asApp((tx) => tx.execute(sql`select * from tmp_empty`))),
      ).toBeOneOf(["42704", "22P02"]);
    } finally {
      await db.execute(sql`drop table if exists tmp_empty`);
    }
  });

  it("a user context without an org cannot read any org table", async () => {
    for (const table of orgTables.filter((t) => t !== "org_membership")) {
      expect(
        await sqlState(
          inContext({ userId: a.userId }, (tx) =>
            tx.execute(sql.raw(`select * from "${table}"`)),
          ),
        ),
        table,
      ).toBe("22P02");
    }
  });

  it("org A sees only its own rows", async () => {
    for (const table of orgTables) {
      const owned = await count(db, table, `where org_id = '${a.orgId}'`);
      expect(owned, table).toBeGreaterThanOrEqual(1);
      await inContext({ orgId: a.orgId }, async (tx) => {
        expect(await count(tx, table), table).toBe(owned);
        expect(
          await count(tx, table, `where org_id = '${b.orgId}'`),
          table,
        ).toBe(0);
      });
    }
  });

  it("org A cannot move its rows to org B", async () => {
    for (const table of orgTables) {
      const denied = await deniedByRls(
        inContext({ orgId: a.orgId }, (tx) =>
          tx.execute(
            sql.raw(
              `update "${table}" set org_id = '${b.orgId}' where org_id = '${a.orgId}'`,
            ),
          ),
        ),
      );
      expect(denied, table).toBe(true);
    }
  });

  it("org A cannot delete org B rows", async () => {
    for (const table of orgTables) {
      const before = await count(db, table, `where org_id = '${b.orgId}'`);
      const del = inContext({ orgId: a.orgId }, (tx) =>
        tx.execute(
          sql.raw(`delete from "${table}" where org_id = '${b.orgId}'`),
        ),
      );
      if (NO_DELETE_RIGHT.has(table)) {
        // No DELETE right at all: refused with 42501 before any row is looked at.
        expect(await deniedByRls(del), table).toBe(true);
      } else {
        expect((await del).affectedRows ?? 0, table).toBe(0);
      }
      expect(await count(db, table, `where org_id = '${b.orgId}'`), table).toBe(
        before,
      );
    }
  });

  it("org A cannot insert a row for org B", async () => {
    const denied = await deniedByRls(
      inContext({ orgId: a.orgId }, (tx) =>
        tx.execute(
          sql`insert into contact (org_id, display_name) values (${b.orgId}, 'x')`,
        ),
      ),
    );
    expect(denied).toBe(true);
  });

  it("a user context finds the user's own org and membership only", async () => {
    await inContext({ userId: a.userId }, async (tx) => {
      const orgs = await tx.execute(sql`select id from organisation`);
      expect(orgs.rows.map((r) => r.id)).toEqual([a.orgId]);
      const members = await tx.execute(sql`select org_id from org_membership`);
      expect(members.rows.map((r) => r.org_id)).toEqual([a.orgId]);
    });
  });

  it("a user context alone cannot add a membership", async () => {
    const denied = await deniedByRls(
      inContext({ userId: a.userId }, (tx) =>
        tx.execute(
          sql`insert into org_membership (org_id, user_id) values (${b.orgId}, ${a.userId})`,
        ),
      ),
    );
    expect(denied).toBe(true);
  });

  it("org context A sees only organisation A", async () => {
    await inContext({ orgId: a.orgId }, async (tx) => {
      const orgs = await tx.execute(sql`select id from organisation`);
      expect(orgs.rows.map((r) => r.id)).toEqual([a.orgId]);
      expect(await count(tx, "organisation", `where id = '${b.orgId}'`)).toBe(
        0,
      );
    });
  });

  it("a user context cannot delete or update its organisation", async () => {
    const del = await inContext({ userId: a.userId }, (tx) =>
      tx.execute(sql.raw(`delete from organisation where id = '${a.orgId}'`)),
    );
    expect(del.affectedRows ?? 0).toBe(0);
    const upd = await inContext({ userId: a.userId }, (tx) =>
      tx.execute(
        sql.raw(`update organisation set name = name where id = '${a.orgId}'`),
      ),
    );
    expect(upd.affectedRows ?? 0).toBe(0);
    expect(await count(db, "organisation", `where id = '${a.orgId}'`)).toBe(1);
  });

  it("a user context cannot delete or update its membership", async () => {
    const del = await inContext({ userId: a.userId }, (tx) =>
      tx.execute(
        sql.raw(`delete from org_membership where org_id = '${a.orgId}'`),
      ),
    );
    expect(del.affectedRows ?? 0).toBe(0);
    const upd = await inContext({ userId: a.userId }, (tx) =>
      tx.execute(
        sql.raw(
          `update org_membership set org_id = org_id where org_id = '${a.orgId}'`,
        ),
      ),
    );
    expect(upd.affectedRows ?? 0).toBe(0);
    expect(
      await count(db, "org_membership", `where org_id = '${a.orgId}'`),
    ).toBeGreaterThanOrEqual(1);
  });
});
