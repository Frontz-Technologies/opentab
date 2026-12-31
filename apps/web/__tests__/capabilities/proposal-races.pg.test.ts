/**
 * Races on one proposal, on real connections as opentab_app (PGlite has one
 * connection), through the service: approve, edit, reject and withdraw in
 * both orders, a running follow-up step, and a record changed between the dry
 * run and the approval. A test holds one side inside its transaction, starts
 * the other, waits until PostgreSQL shows it blocked, then lets go. Runs only
 * against real PostgreSQL (TENANCY_PG=1, see tenancy.pg.test.ts); CI fails
 * when TENANCY_PG is missing. A red test here is a finding, not a rerun.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { createDb, type Db } from "@opentab/db";
import {
  auditEvents,
  contacts,
  organisations,
  proposals,
  users,
} from "@opentab/db/schema";
import {
  createExecutor,
  createProposals,
  defineCapability,
  defineEntity,
  defineRegistry,
  withdrawOpen,
} from "@/lib/capabilities";
import { proposalArea } from "@/lib/capabilities/areas/proposal";
import { CapabilityError } from "@/lib/capabilities/core/errors";
import type { Facts } from "@/lib/capabilities/core/diff";
import { ctxFor } from "../helpers/capability-fixtures";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `races_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;
const R_ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const R_USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";

let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;

/** Holds one handler call, or one follow-up step, until the test lets go. */
const probe = {
  hold: false,
  hook: false,
  entered: () => {},
  release: () => {},
  gate: Promise.resolve(),
  hookEntered: () => {},
  hookRelease: () => {},
  hookGate: Promise.resolve(),
};

function holdNextHandler() {
  probe.hold = true;
  probe.gate = new Promise<void>((r) => (probe.release = r));
  return new Promise<void>((r) => (probe.entered = r));
}

function holdNextHook() {
  probe.hook = true;
  probe.hookGate = new Promise<void>((r) => (probe.hookRelease = r));
  return new Promise<void>((r) => (probe.hookEntered = r));
}

const entity = defineEntity({
  name: "contact",
  title: "Contact",
  description: "A contact.",
  singleton: false,
});

async function contactFacts(ctx: { db: Db }, id?: string): Promise<Facts> {
  if (!id) return {};
  const [row] = await ctx.db
    .select()
    .from(contacts)
    .where(eq(contacts.id, id))
    .for("update");
  return row ? { displayName: row.displayName, email: row.email } : {};
}

const updateContact = defineCapability({
  name: "update_contact",
  entity: "contact",
  operation: "update",
  effect: "write",
  title: "Update contact",
  description: "Changes a contact.",
  input: z.strictObject({
    id: z.uuid(),
    email: z.string().max(60).optional(),
  }),
  output: z.object({ id: z.uuid() }),
  risk: "R1",
  permission: "books.write",
  surfaces: ["web", "agent", "mcp"],
  facts: (ctx, input) => contactFacts(ctx, input.id),
  handler: async (ctx, { id, ...data }) => {
    const [row] = await ctx.db
      .update(contacts)
      .set(data)
      .where(eq(contacts.id, id))
      .returning({ id: contacts.id });
    if (!row) throw new CapabilityError("not_found", "Contact not found");
    if (probe.hold) {
      probe.hold = false;
      probe.entered();
      await probe.gate;
    }
    if (probe.hook) {
      probe.hook = false;
      ctx.afterCommit(async () => {
        probe.hookEntered();
        await probe.hookGate;
      });
    }
    return row;
  },
});

const registry = defineRegistry(
  [entity, ...proposalArea.entities],
  [updateContact, ...proposalArea.capabilities],
);
const proposalsOf = () => createProposals(registry);
const rejectExec = createExecutor(registry);

const base = () => pool as unknown as Db;
const agent = (threadId: string | null = null) => ({
  ...ctxFor(base(), { channel: "agent", actor: { kind: "agent", threadId } }),
  principal: {
    orgId: R_ORG,
    userId: R_USER,
    role: "owner" as const,
    demo: false,
  },
});
const web = () => ({
  ...ctxFor(base()),
  principal: {
    orgId: R_ORG,
    userId: R_USER,
    role: "owner" as const,
    demo: false,
  },
});

async function blockedOn(table: string) {
  await vi.waitFor(
    async () => {
      const rows = await owner.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks l join pg_stat_activity a on a.pid = l.pid
            where not l.granted and a.query ilike ${`%"${table}"%`}`,
      );
      expect((rows as unknown as { n: number }[])[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 8_000 },
  );
}

async function newContact() {
  const id = randomUUID();
  await owner.insert(contacts).values({
    id,
    orgId: R_ORG,
    displayName: "Example Ltd",
    company: "Example Ltd",
    email: "old@example.test",
  });
  return id;
}

async function newThread() {
  const id = randomUUID();
  await owner.execute(
    sql`insert into ai_chat_thread (id, org_id, user_id, title, messages_json) values (${id}, ${R_ORG}, ${R_USER}, 't', '[]')`,
  );
  return id;
}

async function open(contactId: string, threadId: string | null = null) {
  const out = await proposalsOf().propose(agent(threadId), "update_contact", {
    id: contactId,
    email: "new@example.test",
  });
  if (out.status !== "pending")
    expect.unreachable(`not pending: ${out.status}`);
  return out;
}

const emailOf = async (id: string) =>
  (await owner.select().from(contacts).where(eq(contacts.id, id)))[0].email;
const rowOf = async (id: string) =>
  (await owner.select().from(proposals).where(eq(proposals.id, id)))[0];
const okAudits = async (id: string) =>
  (
    await owner
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.approvalId, id), eq(auditEvents.outcome, "ok")))
  ).length;
const edit = (id: string, contactId: string, email: string, revision = 1) =>
  proposalsOf().editProposal(web(), {
    id,
    revision,
    input: { id: contactId, email },
  });
const approve = (id: string, revision = 1) =>
  proposalsOf().runProposal(web(), { id, revision });
const reject = (id: string) => rejectExec("reject_proposal", { id }, web());

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("races on one proposal, real connections", () => {
  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "pg-test-secret";
    owner = createDb(process.env.DATABASE_URL!, { max: 4 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    pool = createDb(url.toString(), { max: 8 });
    await owner.insert(organisations).values(
      testOrg({
        id: R_ORG,
        name: "Org",
        slug: "races-pg",
        defaultCurrency: "EUR",
      }),
    );
    await owner
      .insert(users)
      .values({ id: R_USER, email: "races-pg@example.test", name: "User" });
  });

  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, R_ORG));
    await owner.delete(users).where(eq(users.id, R_USER));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("two approvals with a follow-up step still running: one write, the second is not an error", async () => {
    const id = await newContact();
    const r = await open(id);
    const hooked = holdNextHook();
    const first = approve(r.id);
    await hooked;
    const second = await approve(r.id);
    expect(second.status === "done" || second.status === "closed").toBe(true);
    expect(second).not.toHaveProperty("error");
    probe.hookRelease();
    expect((await first).status).toBe("done");
    expect(await emailOf(id)).toBe("new@example.test");
    expect(await okAudits(r.id)).toBe(1);
    expect((await rowOf(r.id)).status).toBe("done");
  });

  it("approve first, edit meanwhile: the edit finds the proposal done and changes nothing", async () => {
    const id = await newContact();
    const r = await open(id);
    const inHandler = holdNextHandler();
    const approving = approve(r.id);
    await inHandler;
    const editing = edit(r.id, id, "edit@example.test");
    await blockedOn("contact");
    probe.release();
    expect((await approving).status).toBe("done");
    expect(await editing).toEqual({ status: "closed", state: "done" });
    expect(await emailOf(id)).toBe("new@example.test");
    expect((await rowOf(r.id)).editedInput).toBeNull();
    expect(await okAudits(r.id)).toBe(1);
  });

  it("edit first, approve with the old revision: nothing runs, the card asks again", async () => {
    const id = await newContact();
    const r = await open(id);
    expect((await edit(r.id, id, "edit@example.test")).status).toBe("edited");
    expect(await approve(r.id, 1)).toMatchObject({
      status: "changed",
      revision: 2,
    });
    expect(await emailOf(id)).toBe("old@example.test");
  });

  it("an edit that is slow and an approval that starts meanwhile: the approval runs what was shown, the edit is closed", async () => {
    const id = await newContact();
    const r = await open(id);
    const inHandler = holdNextHandler();
    const editing = edit(r.id, id, "edit@example.test");
    await inHandler;
    const approving = approve(r.id);
    await blockedOn("contact");
    probe.release();
    expect((await approving).status).toBe("done");
    expect(await editing).toEqual({ status: "closed", state: "done" });
    expect(await emailOf(id)).toBe("new@example.test");
    expect(await okAudits(r.id)).toBe(1);
  });

  it("approve first, reject meanwhile: the rejection gets conflict, the write stays", async () => {
    const id = await newContact();
    const r = await open(id);
    const inHandler = holdNextHandler();
    const approving = approve(r.id);
    await inHandler;
    const rejecting = reject(r.id);
    await blockedOn("proposal");
    probe.release();
    expect((await approving).status).toBe("done");
    expect(await rejecting).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect((await rowOf(r.id)).status).toBe("done");
    expect(await emailOf(id)).toBe("new@example.test");
  });

  it("reject first, approve after: closed as rejected, nothing written", async () => {
    const id = await newContact();
    const r = await open(id);
    expect((await reject(r.id)).ok).toBe(true);
    expect(await approve(r.id)).toEqual({
      status: "closed",
      state: "rejected",
    });
    expect(await emailOf(id)).toBe("old@example.test");
    expect(await okAudits(r.id)).toBe(0);
  });

  it("approve first, withdraw meanwhile: nothing is withdrawn, the write stays", async () => {
    const id = await newContact();
    const thread = await newThread();
    const r = await open(id, thread);
    const inHandler = holdNextHandler();
    const approving = approve(r.id);
    await inHandler;
    const withdrawing = withdrawOpen(agent(thread), thread);
    await blockedOn("proposal");
    probe.release();
    expect((await approving).status).toBe("done");
    expect(await withdrawing).toBe(0);
    expect((await rowOf(r.id)).status).toBe("done");
    expect(await emailOf(id)).toBe("new@example.test");
  });

  it("withdraw first, approve after: closed as withdrawn, nothing written", async () => {
    const id = await newContact();
    const thread = await newThread();
    const r = await open(id, thread);
    expect(await withdrawOpen(agent(thread), thread)).toBe(1);
    expect(await approve(r.id)).toEqual({
      status: "closed",
      state: "withdrawn",
    });
    expect(await emailOf(id)).toBe("old@example.test");
  });

  it("two edits at once: one is saved, the other gets the current revision", async () => {
    const id = await newContact();
    const r = await open(id);
    const [a, b] = await Promise.all([
      edit(r.id, id, "a@example.test"),
      edit(r.id, id, "b@example.test"),
    ]);
    expect([a.status, b.status].sort()).toEqual(["changed", "edited"]);
    for (const out of [a, b]) {
      expect(out).toMatchObject({ revision: 2 });
    }
    expect((await rowOf(r.id)).revision).toBe(2);
  });

  it("edit against withdraw: the edit sees the withdrawal, nothing is saved", async () => {
    const id = await newContact();
    const thread = await newThread();
    const r = await open(id, thread);
    const inHandler = holdNextHandler();
    const editing = edit(r.id, id, "edit@example.test");
    await inHandler;
    expect(await withdrawOpen(agent(thread), thread)).toBe(1);
    probe.release();
    expect(await editing).toEqual({ status: "closed", state: "withdrawn" });
    expect((await rowOf(r.id)).editedInput).toBeNull();
  });

  it("edit first, reject meanwhile: the edit is closed as rejected, nothing is saved", async () => {
    const id = await newContact();
    const r = await open(id);
    const inHandler = holdNextHandler();
    const editing = edit(r.id, id, "edit@example.test");
    await inHandler;
    expect((await reject(r.id)).ok).toBe(true);
    probe.release();
    expect(await editing).toEqual({ status: "closed", state: "rejected" });
    expect(await rowOf(r.id)).toMatchObject({
      status: "rejected",
      editedInput: null,
      revision: 1,
    });
    expect(await approve(r.id)).toEqual({
      status: "closed",
      state: "rejected",
    });
    expect(await emailOf(id)).toBe("old@example.test");
  });

  it("the record changed between the dry run and the approval: nothing runs, the card shows the new diff", async () => {
    const id = await newContact();
    const r = await open(id);
    const changing = new Promise<void>((entered) => {
      void owner.transaction(async (tx) => {
        await tx
          .update(contacts)
          .set({ email: "other@example.test" })
          .where(eq(contacts.id, id));
        entered();
        await probe.gate;
      });
    });
    probe.gate = new Promise<void>((resolve) => (probe.release = resolve));
    await changing;
    const approving = approve(r.id);
    await blockedOn("contact");
    probe.release();
    expect(await approving).toMatchObject({ status: "changed", revision: 2 });
    expect(await emailOf(id)).toBe("other@example.test");
    expect(await rowOf(r.id)).toMatchObject({ status: "pending", revision: 2 });
    expect(await okAudits(r.id)).toBe(0);
  });
});
