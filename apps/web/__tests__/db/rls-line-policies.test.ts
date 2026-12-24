// A line or attachment is readable and writable only while its parent document is visible in the tenant scope.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { seedOrg, type SeededOrg } from "../helpers/tenant-fixture";

type Executor = Pick<TestDatabase, "execute">;

interface TableSpec {
  name: string;
  fk: string;
  parent: string;
  cols: string[];
  vals: (string | number)[];
}

const FILE_COLS = [
  "file_path",
  "file_name",
  "mime_type",
  "file_size",
  "file_hash",
];
const FILE_VALS = ["p", "n.pdf", "application/pdf", 1, "h"];

const TABLES: TableSpec[] = [
  {
    name: "invoice_item",
    fk: "invoice_id",
    parent: "invoice",
    cols: ["name"],
    vals: ["x"],
  },
  {
    name: "quote_item",
    fk: "quote_id",
    parent: "quote",
    cols: ["name"],
    vals: ["x"],
  },
  {
    name: "credit_note_item",
    fk: "credit_note_id",
    parent: "credit_note",
    cols: ["name"],
    vals: ["x"],
  },
  {
    name: "expense_item",
    fk: "expense_id",
    parent: "expense",
    cols: ["name"],
    vals: ["x"],
  },
  {
    name: "invoice_attachment",
    fk: "invoice_id",
    parent: "invoice",
    cols: FILE_COLS,
    vals: FILE_VALS,
  },
  {
    name: "expense_attachment",
    fk: "expense_id",
    parent: "expense",
    cols: FILE_COLS,
    vals: FILE_VALS,
  },
];

const ROLLBACK = new Error("rollback");

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: SeededOrg;
let b: SeededOrg;
let aParents: Record<string, string>;
let bParents: Record<string, string>;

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

/** Runs `fn` in a scope of org A and rolls the transaction back at the end. */
async function inScopeThenRollBack(
  fn: (tx: Executor) => Promise<void>,
): Promise<void> {
  await inContext({ orgId: a.orgId }, async (tx) => {
    await fn(tx);
    throw ROLLBACK;
  }).catch((e: unknown) => {
    if (e !== ROLLBACK) throw e;
  });
}

/** One transaction as the app role with no app.* setting at all. */
function asApp<T>(fn: (tx: Executor) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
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

async function sqlState(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.code ?? e.cause?.code ?? null;
  }
}

async function parentIds(orgId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of ["invoice", "credit_note", "quote", "expense"]) {
    const res = await db.execute(
      sql.raw(`select id from "${p}" where org_id = '${orgId}'`),
    );
    out[p] = res.rows[0]!.id as string;
  }
  return out;
}

function lineValues(t: TableSpec, parentId: string, id?: string) {
  const values = [
    ...(id ? [sql`${id}`] : []),
    sql`${parentId}`,
    ...t.vals.map((v) => sql`${v}`),
  ];
  const cols = [...(id ? ["id"] : []), t.fk, ...t.cols].join(", ");
  return sql`(${sql.raw(cols)}) values (${sql.join(values, sql`, `)})`;
}

function insertLine(ex: Executor, t: TableSpec, parentId: string) {
  return ex.execute(
    sql`insert into ${sql.raw(t.name)} ${lineValues(t, parentId)}`,
  );
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = await seedOrg(db, "a");
  b = await seedOrg(db, "b");
  aParents = await parentIds(a.orgId);
  bParents = await parentIds(b.orgId);
  for (const t of TABLES) {
    for (const parents of [aParents, bParents]) {
      await insertLine(db, t, parents[t.parent]!);
      await insertLine(db, t, parents[t.parent]!);
    }
  }
});

afterAll(async () => {
  await teardown();
});

describe("row-level security on lines and attachments", () => {
  it("org A sees exactly its own lines and none of B's", async () => {
    for (const t of TABLES) {
      const owned = await count(
        db,
        t.name,
        `where ${t.fk} = '${aParents[t.parent]}'`,
      );
      expect(owned, t.name).toBe(2);
      await inContext({ orgId: a.orgId }, async (tx) => {
        expect(await count(tx, t.name), t.name).toBe(owned);
        expect(
          await count(tx, t.name, `where ${t.fk} = '${bParents[t.parent]}'`),
          t.name,
        ).toBe(0);
      });
    }
  });

  it("org A cannot insert a line for B's parent but can for its own", async () => {
    for (const t of TABLES) {
      expect(
        await sqlState(
          inContext({ orgId: a.orgId }, (tx) =>
            insertLine(tx, t, bParents[t.parent]!),
          ),
        ),
        t.name,
      ).toBe("42501");
      await inScopeThenRollBack(async (tx) => {
        await insertLine(tx, t, aParents[t.parent]!);
        expect(await count(tx, t.name), t.name).toBe(3);
      });
    }
  });

  it("org A cannot change B's lines or move its own to B's parent", async () => {
    for (const t of TABLES) {
      const bWhere = `where ${t.fk} = '${bParents[t.parent]}'`;
      const res = await inContext({ orgId: a.orgId }, (tx) =>
        tx.execute(
          sql.raw(`update "${t.name}" set ${t.fk} = ${t.fk} ${bWhere}`),
        ),
      );
      expect(res.affectedRows ?? 0, t.name).toBe(0);
      expect(
        await sqlState(
          inContext({ orgId: a.orgId }, (tx) =>
            tx.execute(
              sql.raw(
                `update "${t.name}" set ${t.fk} = '${bParents[t.parent]}' where ${t.fk} = '${aParents[t.parent]}'`,
              ),
            ),
          ),
        ),
        t.name,
      ).toBe("42501");
      expect(await count(db, t.name, bWhere), t.name).toBe(2);
    }
  });

  it("org A cannot delete B's lines but can delete its own", async () => {
    for (const t of TABLES) {
      const bWhere = `where ${t.fk} = '${bParents[t.parent]}'`;
      const res = await inContext({ orgId: a.orgId }, (tx) =>
        tx.execute(sql.raw(`delete from "${t.name}" ${bWhere}`)),
      );
      expect(res.affectedRows ?? 0, t.name).toBe(0);
      expect(await count(db, t.name, bWhere), t.name).toBe(2);
      await inScopeThenRollBack(async (tx) => {
        const own = await tx.execute(
          sql.raw(
            `delete from "${t.name}" where ${t.fk} = '${aParents[t.parent]}'`,
          ),
        );
        expect(own.affectedRows ?? 0, t.name).toBe(2);
      });
    }
  });

  it("org A cannot reach a line of B with insert ... on conflict", async () => {
    for (const t of TABLES) {
      const bWhere = `where ${t.fk} = '${bParents[t.parent]}'`;
      const found = await db.execute(
        sql.raw(`select id from "${t.name}" ${bWhere} limit 1`),
      );
      const bLineId = found.rows[0]!.id as string;
      const upsert = (parent: string, action: string) =>
        sqlState(
          inContext({ orgId: a.orgId }, (tx) =>
            tx.execute(
              sql`insert into ${sql.raw(t.name)} ${lineValues(t, parent, bLineId)} on conflict (id) ${sql.raw(action)}`,
            ),
          ),
        );
      expect(
        await upsert(
          aParents[t.parent]!,
          `do update set ${t.fk} = excluded.${t.fk}`,
        ),
        `${t.name} do update`,
      ).toBe("42501");
      expect(
        await upsert(bParents[t.parent]!, "do nothing"),
        `${t.name} do nothing`,
      ).toBe("42501");
      expect(
        await count(
          db,
          t.name,
          `where id = '${bLineId}' and ${t.fk} = '${bParents[t.parent]}'`,
        ),
        t.name,
      ).toBe(1);
    }
  });

  it("opentab_app outside any scope cannot read or write a line", async () => {
    for (const t of TABLES) {
      for (const stmt of [
        `select * from "${t.name}"`,
        `insert into "${t.name}" default values`,
        `update "${t.name}" set ${t.fk} = ${t.fk}`,
        `delete from "${t.name}"`,
      ]) {
        expect(
          await sqlState(asApp((tx) => tx.execute(sql.raw(stmt)))),
          `${t.name}: ${stmt}`,
        ).toBeOneOf(["42704", "22P02"]);
      }
    }
  });

  it("a user context without an org cannot read a line", async () => {
    for (const t of TABLES) {
      expect(
        await sqlState(
          inContext({ userId: a.userId }, (tx) =>
            tx.execute(sql.raw(`select * from "${t.name}"`)),
          ),
        ),
        t.name,
      ).toBe("22P02");
    }
  });

  it("a join to the parent shows no line of another org", async () => {
    for (const t of TABLES) {
      await inContext({ orgId: a.orgId }, async (tx) => {
        const res = await tx.execute(
          sql.raw(
            `select count(*)::int as n from "${t.name}" l join "${t.parent}" p on p.id = l.${t.fk} where p.org_id = '${b.orgId}'`,
          ),
        );
        expect(Number(res.rows[0]?.n ?? 0), t.name).toBe(0);
      });
    }
  });
});
