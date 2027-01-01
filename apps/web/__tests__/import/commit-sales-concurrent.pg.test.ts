/**
 * Two imports of one company at once on a real PostgreSQL, through the
 * capability on separate connections as opentab_app: every document and every
 * new contact is saved exactly once, and two files that name the same new
 * clients in opposite order do not deadlock. A third connection holds the first
 * document of each call until both calls wait, so the overlap is forced. Runs
 * only with TENANCY_PG=1 and DATABASE_URL naming a migrated database owned by a
 * superuser; CI fails the file when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { contacts, documents, organisations, users } from "@opentab/db/schema";
import { testOrg } from "@opentab/db/test-utils";
import { execute } from "@/lib/capabilities";
import { ctxFor } from "../helpers/capability-fixtures";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";

const { holder, files } = vi.hoisted(() => ({
  holder: { current: null as unknown },
  files: new Map<string, Buffer>(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The organisation's currency is read before the command opens.
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFile: async (key: string) => files.get(key.split("/").at(-1)!),
  isMissingFileError: () => false,
}));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const SUFFIX = randomUUID().slice(0, 8);
const ROLE = `import_pg_${SUFFIX}`;
const GATE = `import_gate_${SUFFIX}`;
const HEADERS = [
  "invoiceNumber",
  "issueDate",
  "contactName",
  "total",
  "itemName",
  "quantity",
  "unitPrice",
  "taxRate",
];

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("two sales imports at once (PostgreSQL)", () => {
  let owner: ReturnType<typeof createDb>;
  let pool: ReturnType<typeof createDb>;
  const orgIds: string[] = [];
  const userId = randomUUID();

  async function newOrg() {
    const orgId = randomUUID();
    orgIds.push(orgId);
    await owner.insert(organisations).values(
      testOrg({
        id: orgId,
        name: "Import race",
        slug: `import-pg-${orgId}`,
        defaultCurrency: "EUR",
      }),
    );
    return orgId;
  }

  /** Stores a file of one line per document, `[number, client]`. */
  function upload(documentsOfFile: [string, string][]) {
    const importId = `tmp_${randomUUID()}`;
    const lines = documentsOfFile.map(([number, client]) =>
      [number, "2026-03-01", client, "10.00", "Work", "1", "10.00", "0"].join(
        ",",
      ),
    );
    files.set(
      `${importId}.csv`,
      Buffer.from([HEADERS.join(","), ...lines].join("\n")),
    );
    return importId;
  }

  async function importFile(orgId: string, importId: string) {
    const ctx = ctxFor(pool as unknown as Db);
    const result = await execute(
      "import_records",
      {
        entityKey: "invoices",
        importId,
        mapping: Object.fromEntries(HEADERS.map((h) => [h, h])),
        skippedByUser: [],
        createContacts: true,
        pricesIncludeTax: false,
        numberFormat: "eu",
      },
      { ...ctx, principal: { ...ctx.principal, orgId, userId } },
    );
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.data;
  }

  /** Runs both imports while the gate is closed, and opens it once both wait. */
  async function overlapped(orgId: string, first: string, second: string) {
    let both!: Promise<Awaited<ReturnType<typeof importFile>>[]>;
    await owner.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${GATE}, 0))`,
      );
      const pid = await backendPid(tx);
      const queued = (n: number) =>
        vi.waitFor(
          async () =>
            expect(await waitingBehind(owner, pid)).toBeGreaterThanOrEqual(n),
          { timeout: 10_000, interval: 50 },
        );
      const a = importFile(orgId, first);
      await queued(1);
      const b = importFile(orgId, second);
      both = Promise.all([a, b]);
      await queued(2);
    });
    return both;
  }

  const saved = async (orgId: string) => ({
    documents: (
      await owner.select().from(documents).where(eq(documents.orgId, orgId))
    ).length,
    contacts: (
      await owner.select().from(contacts).where(eq(contacts.orgId, orgId))
    ).length,
  });

  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 3 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    pool = createDb(url.toString(), { max: 8 });
    holder.current = pool;
    await owner
      .insert(users)
      .values({ id: userId, email: `${ROLE}@example.test`, name: "User" });
    // A document numbered GATE- waits while the test holds the gate.
    await owner.execute(
      sql.raw(`create function ${GATE}() returns trigger as $$
        begin
          if new.number like '${SUFFIX}-GATE-%' then
            perform pg_advisory_xact_lock_shared(hashtextextended('${GATE}', 0));
          end if;
          return new;
        end $$ language plpgsql`),
    );
    await owner.execute(
      sql.raw(`create trigger ${GATE} before insert on document
        for each row execute function ${GATE}()`),
    );
  });

  afterAll(async () => {
    await owner.execute(sql.raw(`drop trigger ${GATE} on document`));
    await owner.execute(sql.raw(`drop function ${GATE}()`));
    for (const id of orgIds)
      await owner.delete(organisations).where(eq(organisations.id, id));
    await owner.delete(users).where(eq(users.id, userId));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("saves each document and each contact once when the same file runs twice at once", async () => {
    const orgId = await newOrg();
    const file = upload([
      [`${SUFFIX}-GATE-1`, "Client One"],
      ["CC-2", "Client Two"],
      ["CC-3", "Client One"],
      ["", "Client Two"],
    ]);
    const [a, b] = await overlapped(orgId, file, file);
    expect([...a.refused, ...b.refused]).toEqual([]);
    expect(a.created + b.created).toBe(4);
    expect(await saved(orgId)).toEqual({ documents: 4, contacts: 2 });

    const third = await importFile(orgId, file);
    expect(third).toMatchObject({ created: 0, skippedDup: 4, refused: [] });
  }, 30_000);

  it("saves two files that create the same clients in opposite order", async () => {
    const orgId = await newOrg();
    const first = upload([
      [`${SUFFIX}-GATE-A1`, "Client X"],
      ["A-2", "Client Y"],
    ]);
    const second = upload([
      [`${SUFFIX}-GATE-B1`, "Client Y"],
      ["B-2", "Client X"],
    ]);
    const [a, b] = await overlapped(orgId, first, second);
    expect([...a.refused, ...b.refused]).toEqual([]);
    expect([a.created, b.created]).toEqual([2, 2]);
    expect(await saved(orgId)).toEqual({ documents: 4, contacts: 2 });
  }, 30_000);
});
