import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@opentab/db";
import {
  auditEvents,
  contacts,
  idempotencyKeys,
  organisations,
  proposals,
  users,
} from "@opentab/db/schema";
import {
  createProposals,
  defineCapability,
  defineEntity,
  defineRegistry,
  createExecutor,
  outcomeOf,
  viewOf,
  withdrawOpen,
  type Capability,
} from "@/lib/capabilities";
import type { Facts } from "@/lib/capabilities/core/diff";
import { CapabilityError } from "@/lib/capabilities/core/errors";
import { proposalArea } from "@/lib/capabilities/areas/proposal";
import {
  proposalBytes,
  readRow,
  tooLargeDiff,
} from "@/lib/capabilities/proposals/store";
import {
  createContactDef,
  ctxFor,
  ORG,
  setupDb,
  USER,
} from "../helpers/capability-fixtures";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const logged = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/lib/logging", async (original) => {
  const real = await original<typeof import("@/lib/logging")>();
  const note = (...a: unknown[]) => void logged.calls.push(a);
  return {
    ...real,
    createLogger: () => ({ debug: note, info: note, warn: note, error: note }),
  };
});

/** One-shot: runs before the next `execute`, after the service read the row, so a test can change the row in between. */
const tap = vi.hoisted(() => ({
  after: null as null | (() => Promise<unknown>),
}));
vi.mock("@/lib/capabilities/core/executor", async (original) => {
  const real =
    await original<typeof import("@/lib/capabilities/core/executor")>();
  return {
    ...real,
    createExecutor: (...args: Parameters<typeof real.createExecutor>) => {
      const execute = real.createExecutor(...args);
      return async (...call: Parameters<typeof execute>) => {
        const fn = tap.after;
        tap.after = null;
        logged.calls = [];
        if (fn) await fn();
        return execute(...call);
      };
    },
  };
});

/** Makes the bookkeeping after a commit fail, as if the process died there. */
const store = vi.hoisted(() => ({ down: false }));
vi.mock("@/lib/capabilities/proposals/store", async (original) => {
  const real =
    await original<typeof import("@/lib/capabilities/proposals/store")>();
  return {
    ...real,
    markDoneError: (...a: Parameters<typeof real.markDoneError>) => {
      if (store.down) throw new Error("connection lost");
      return real.markDoneError(...a);
    },
  };
});

const OTHER_ORG = "66666666-6666-4666-8666-666666666666";
const OTHER_USER = "55555555-5555-4555-8555-555555555555";
const THREAD = "77777777-7777-4777-8777-777777777777";
const CONTACT = "99999999-9999-4999-8999-999999999999";

const entity = defineEntity({
  name: "contact",
  title: "Contact",
  description: "A contact.",
  singleton: false,
});

const control = { fail: false, hook: false };

async function contactFacts(ctx: { db: Db }, id?: string): Promise<Facts> {
  if (!id) return {};
  const [row] = await ctx.db
    .select()
    .from(contacts)
    .where(eq(contacts.id, id))
    .for("update");
  return row
    ? {
        displayName: row.displayName,
        email: row.email,
        defaultCurrency: row.defaultCurrency,
        notes: row.notes,
      }
    : {};
}

/** Copies the organisation's currency, so a setting change alters the effect. */
const updateContact = defineCapability({
  name: "update_contact",
  entity: "contact",
  operation: "update",
  effect: "write",
  title: "Update contact",
  description: "Changes a contact.",
  input: z.strictObject({
    id: z.uuid(),
    displayName: z.string().min(1).max(40).optional(),
    email: z.string().max(40).optional(),
    notes: z.string().max(60_000).optional(),
  }),
  output: z.object({ id: z.uuid() }),
  risk: "R1",
  permission: "books.write",
  surfaces: ["web", "agent", "mcp"],
  facts: (ctx, input) => contactFacts(ctx, input.id),
  handler: async (ctx, { id, ...data }) => {
    if (control.fail) throw new CapabilityError("conflict", "Try later.");
    const [org] = await ctx.db
      .select({ c: organisations.defaultCurrency })
      .from(organisations)
      .where(eq(organisations.id, ctx.principal.orgId));
    const [row] = await ctx.db
      .update(contacts)
      .set({ ...data, defaultCurrency: org.c })
      .where(eq(contacts.id, id))
      .returning({ id: contacts.id });
    if (!row) throw new CapabilityError("not_found", "Contact not found");
    if (control.hook) {
      ctx.afterCommit(() => {
        throw new CapabilityError("external_failed", "Mail not sent.");
      });
    }
    return row;
  },
});

const asR2 = { ...updateContact, risk: "R2" } as Capability;
const registryOf = (...caps: Capability[]) =>
  defineRegistry(
    [entity, ...proposalArea.entities],
    [...caps, ...proposalArea.capabilities],
  );
const reject = (db: Db) => createExecutor(registryOf(updateContact));

let db: Db;
let teardown: () => Promise<void>;
let p: ReturnType<typeof createProposals>;
const agent = (over = {}) => ({
  ...ctxFor(db, {
    channel: "agent",
    actor: { kind: "agent", threadId: THREAD },
  }),
  ...over,
});
const web = (over = {}) => ({ ...ctxFor(db), ...over });
const auto = () => agent({ approvalMode: "auto" });

const counts = async () => ({
  contacts: (await db.select().from(contacts)).length,
  audit: (await db.select().from(auditEvents)).length,
  keys: (await db.select().from(idempotencyKeys)).length,
});
const email = async () =>
  (await db.select().from(contacts).where(eq(contacts.id, CONTACT)))[0].email;
const rowOf = async (id: string) =>
  (await db.select().from(proposals).where(eq(proposals.id, id)))[0];

beforeEach(async () => {
  ({ db, teardown } = await setupDb());
  Object.assign(control, { fail: false, hook: false });
  store.down = false;
  tap.after = null;
  await db.execute(
    sql`insert into ai_chat_thread (id, org_id, user_id, title, messages_json) values (${THREAD}, ${ORG}, ${USER}, 't', '[]')`,
  );
  await db.insert(contacts).values({
    id: CONTACT,
    orgId: ORG,
    displayName: "Example Ltd",
    email: "old@example.test",
  });
  p = createProposals(registryOf(updateContact));
});
afterEach(() => teardown());

const open = async (
  input: Record<string, unknown> = { id: CONTACT, email: "new@example.test" },
) => {
  const r = await p.propose(agent(), "update_contact", input);
  if (r.status !== "pending") throw new Error(`not pending: ${r.status}`);
  return r;
};

describe("propose", () => {
  it("stores the input as sent and the diff, and changes nothing else", async () => {
    const before = await counts();
    const r = await open();
    expect(r.diff).toEqual({
      email: { before: "old@example.test", after: "new@example.test" },
      defaultCurrency: { before: null, after: "EUR" },
    });
    expect(await counts()).toEqual(before);
    expect(await email()).toBe("old@example.test");
    expect(await rowOf(r.id)).toMatchObject({
      status: "pending",
      revision: 1,
      recordId: CONTACT,
      input: { id: CONTACT, email: "new@example.test" },
    });
  });

  it.each([
    ["an unknown field", { id: CONTACT, phone: "1" }],
    ["a bad value", { id: CONTACT, displayName: "" }],
    ["an unknown record", { id: "88888888-8888-4888-8888-888888888888" }],
    ["a too large input", { id: CONTACT, email: "x".repeat(40_000) }],
  ])("%s: an error, no row", async (_n, input) => {
    const r = await p.propose(agent(), "update_contact", input);
    expect(r.status).toBe("failed");
    expect(await db.select().from(proposals)).toEqual([]);
  });

  it("counts bytes, not characters: Greek text over the limit gets a typed error", async () => {
    const wide = {
      ...updateContact,
      input: z.strictObject({ id: z.uuid(), notes: z.string().max(40_000) }),
    } as Capability;
    const q = createProposals(registryOf(wide));
    const r = await q.propose(agent(), "update_contact", {
      id: CONTACT,
      notes: "α".repeat(20_000),
    });
    expect(r).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await db.select().from(proposals)).toEqual([]);
  });

  it("a role that cannot write, an R3 and an unknown name get no row", async () => {
    const acc = agent();
    acc.principal = { ...acc.principal, role: "accountant" };
    expect(
      (await p.propose(acc, "update_contact", { id: CONTACT })).status,
    ).toBe("failed");
    expect(
      (await p.propose(agent(), "reject_proposal", { id: CONTACT })).status,
    ).toBe("failed");
    expect((await p.propose(agent(), "nope", {})).status).toBe("failed");
    expect(await db.select().from(proposals)).toEqual([]);
  });

  it("a capability without facts cannot be proposed", async () => {
    const bare = { ...updateContact, facts: undefined } as Capability;
    const q = createProposals(registryOf(bare));
    expect(
      (await q.propose(agent(), "update_contact", { id: CONTACT })).status,
    ).toBe("failed");
  });
});

describe("approve", () => {
  it("runs the stored input once; the audit row names the proposal", async () => {
    const r = await open();
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toMatchObject(
      { status: "done" },
    );
    expect(await email()).toBe("new@example.test");
    expect(await rowOf(r.id)).toMatchObject({
      status: "done",
      decidedBy: "user",
    });
    const [a] = await db.select().from(auditEvents);
    expect(a).toMatchObject({
      outcome: "ok",
      approvalId: r.id,
      channel: "agent",
    });
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "done",
    });
  });

  it("an edited input runs as edited, and the view lists the fields changed", async () => {
    const r = await open();
    const e = await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: { id: CONTACT, email: "edit@example.test" },
    });
    expect(e).toMatchObject({ status: "edited", revision: 2 });
    await p.runProposal(web(), { id: r.id, revision: 2 });
    expect(await email()).toBe("edit@example.test");
    const view = viewOf((await readRow(db, web(), r.id))!);
    expect(view.edited).toEqual(["email"]);
    expect(outcomeOf(view)).toMatchObject({
      status: "done",
      editedByUser: ["email"],
      input: { email: "edit@example.test" },
    });
  });

  it("an old revision from a second tab does not run", async () => {
    const r = await open();
    await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: { id: CONTACT, email: "e@example.test" },
    });
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toMatchObject(
      { status: "changed", revision: 2 },
    );
    expect(await email()).toBe("old@example.test");
  });

  it.each([
    ["a new field", { id: CONTACT, email: "a", displayName: "X" }],
    [
      "another record",
      { id: "88888888-8888-4888-8888-888888888888", email: "a" },
    ],
    ["an invalid value", { id: CONTACT, email: "x".repeat(50) }],
  ])("an edit with %s is refused and the row stays", async (_n, input) => {
    const r = await open();
    const e = await p.editProposal(web(), { id: r.id, revision: 1, input });
    expect(e.status).toBe("failed");
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });

  it("the record edited in between: nothing runs, the card asks again with the new diff", async () => {
    const r = await open();
    await db
      .update(contacts)
      .set({ email: "other@example.test" })
      .where(eq(contacts.id, CONTACT));
    const out = await p.runProposal(web(), { id: r.id, revision: 1 });
    expect(out).toMatchObject({ status: "changed", revision: 2 });
    expect(await email()).toBe("other@example.test");
    expect(await rowOf(r.id)).toMatchObject({ status: "pending", revision: 2 });
    expect((await db.select().from(auditEvents)).map((a) => a.outcome)).toEqual(
      ["conflict"],
    );
    expect(await p.runProposal(web(), { id: r.id, revision: 2 })).toMatchObject(
      { status: "done" },
    );
    expect(await email()).toBe("new@example.test");
  });

  it("a setting changed in between: asks again", async () => {
    const r = await open();
    await db
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, ORG));
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toMatchObject(
      { status: "changed" },
    );
    expect(await email()).toBe("old@example.test");
  });

  it("a failing write leaves the card open with the reason; a retry runs", async () => {
    const r = await open();
    control.fail = true;
    const out = await p.runProposal(web(), { id: r.id, revision: 1 });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "conflict" },
    });
    expect(await rowOf(r.id)).toMatchObject({
      status: "pending",
      error: "conflict",
    });
    control.fail = false;
    expect((await p.runProposal(web(), { id: r.id, revision: 1 })).status).toBe(
      "done",
    );
    // The reason of the failed try is gone: a done row holds no old error.
    const done = await rowOf(r.id);
    expect(done).toMatchObject({ status: "done", error: null });
    expect(outcomeOf(viewOf({ ...done, expired: false }))).not.toHaveProperty(
      "error",
    );
  });

  it("a failed follow-up step after the commit is done, with the error", async () => {
    const r = await open();
    control.hook = true;
    const out = await p.runProposal(web(), { id: r.id, revision: 1 });
    expect(out).toMatchObject({
      status: "done",
      error: "external_failed",
    });
    expect(await rowOf(r.id)).toMatchObject({
      status: "done",
      error: "external_failed",
    });
    expect(await email()).toBe("new@example.test");
  });

  it("a write the role may not offer is refused even with the permission", async () => {
    const own = { ...updateContact, permission: "self.manage" } as Capability;
    const q = createProposals(registryOf(own));
    const r = await q.propose(agent(), "update_contact", { id: CONTACT });
    if (r.status !== "pending") throw new Error("not pending");
    const acc = web();
    acc.principal = { ...acc.principal, role: "accountant" };
    expect(await q.runProposal(acc, { id: r.id, revision: 1 })).toMatchObject({
      status: "failed",
      error: { code: "forbidden" },
    });
    expect(await email()).toBe("old@example.test");
  });

  it("the role changed to accountant meanwhile: refused", async () => {
    const r = await open();
    const acc = web();
    acc.principal = { ...acc.principal, role: "accountant" };
    expect(await p.runProposal(acc, { id: r.id, revision: 1 })).toMatchObject({
      status: "failed",
      error: { code: "forbidden" },
    });
    expect(await email()).toBe("old@example.test");
  });
});

describe("closed proposals never run", () => {
  it("rejected: the note reaches the model", async () => {
    const r = await open();
    const res = await reject(db)(
      "reject_proposal",
      { id: r.id, note: "Use the other address" },
      web(),
    );
    expect(res.ok).toBe(true);
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "rejected",
    });
    expect(outcomeOf(viewOf((await readRow(db, web(), r.id))!))).toEqual({
      status: "rejected",
      note: "Use the other address",
    });
    expect(await email()).toBe("old@example.test");
  });

  it("a note over 500 characters is refused; rejecting twice conflicts", async () => {
    const r = await open();
    const ex = reject(db);
    expect(
      (await ex("reject_proposal", { id: r.id, note: "x".repeat(501) }, web()))
        .ok,
    ).toBe(false);
    expect((await ex("reject_proposal", { id: r.id }, web())).ok).toBe(true);
    expect(await ex("reject_proposal", { id: r.id }, web())).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
  });

  it("a store failure while withdrawing is a typed error without the database text", async () => {
    const bad = "not-a-uuid-secret@example.test";
    const err = await withdrawOpen(agent(), bad).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CapabilityError);
    expect(err).toMatchObject({ code: "internal" });
    expect(JSON.stringify([(err as Error).message, logged.calls])).not.toMatch(
      /example\.test|not-a-uuid|update "|params/i,
    );
  });

  it("withdrawn by a new message, only in that thread and for that user", async () => {
    const r = await open();
    expect(
      await withdrawOpen(agent(), "88888888-8888-4888-8888-888888888888"),
    ).toBe(0);
    expect(await withdrawOpen(agent(), THREAD)).toBe(1);
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "withdrawn",
    });
    expect(await email()).toBe("old@example.test");
  });

  it("expired: computed, never runs, cannot be edited", async () => {
    const r = await open();
    await db
      .update(proposals)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(proposals.id, r.id));
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "expired",
    });
    const e = await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: { id: CONTACT },
    });
    expect(e).toEqual({ status: "closed", state: "expired" });
    expect(await email()).toBe("old@example.test");
  });
});

describe("an agent or MCP client never decides", () => {
  it.each([["agent"], ["mcp"]] as const)(
    "%s cannot approve or edit",
    async (channel) => {
      const r = await open();
      const ctx = { ...ctxFor(db, { channel }) };
      expect((await p.runProposal(ctx, { id: r.id, revision: 1 })).status).toBe(
        "failed",
      );
      expect(
        (
          await p.editProposal(ctx, {
            id: r.id,
            revision: 1,
            input: { id: CONTACT },
          })
        ).status,
      ).toBe("failed");
      expect(await email()).toBe("old@example.test");
    },
  );
});

describe("a lost update never misleads", () => {
  const rejectIt = (id: string) => () =>
    reject(db)("reject_proposal", { id }, web());
  const editIt = (id: string, mail: string) => () =>
    p.editProposal(web(), {
      id,
      revision: 1,
      input: { id: CONTACT, email: mail },
    });

  it("an edit that lost to another edit gets the current revision, not a saved one", async () => {
    const r = await open();
    tap.after = editIt(r.id, "other@example.test");
    const out = await editIt(r.id, "mine@example.test")();
    expect(out).toMatchObject({ status: "changed", revision: 2 });
    expect((out as { diff: Record<string, unknown> }).diff).toHaveProperty(
      "email.after",
      "other@example.test",
    );
    expect(await rowOf(r.id)).toMatchObject({
      revision: 2,
      editedInput: { id: CONTACT, email: "other@example.test" },
    });
  });

  it("an edit that lost to a rejection is closed", async () => {
    const r = await open();
    tap.after = rejectIt(r.id);
    expect(await editIt(r.id, "mine@example.test")()).toEqual({
      status: "closed",
      state: "rejected",
    });
  });

  it("a run that failed on a row rejected meanwhile leaves the row as it is", async () => {
    const r = await open();
    control.fail = true;
    tap.after = rejectIt(r.id);
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "rejected",
    });
    expect(await rowOf(r.id)).toMatchObject({
      status: "rejected",
      error: null,
    });
  });

  it("a run that failed on a row edited meanwhile gives the current revision and no error", async () => {
    const r = await open();
    control.fail = true;
    tap.after = async () => {
      control.fail = false;
      await editIt(r.id, "other@example.test")();
      control.fail = true;
    };
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toMatchObject(
      { status: "changed", revision: 2 },
    );
    expect(await rowOf(r.id)).toMatchObject({
      status: "pending",
      revision: 2,
      error: null,
    });
  });

  it("an approval that lost to another approval gets the stored answer, never an error", async () => {
    const r = await open();
    tap.after = () => p.runProposal(web(), { id: r.id, revision: 1 });
    const out = await p.runProposal(web(), { id: r.id, revision: 1 });
    expect(out.status).toBe("done");
    expect(out).not.toHaveProperty("error");
    expect(await email()).toBe("new@example.test");
    expect(await rowOf(r.id)).toMatchObject({ status: "done", error: null });
    expect((await db.select().from(auditEvents)).map((a) => a.outcome)).toEqual(
      ["ok"],
    );
  });

  it("an approval that lost to an edit does not run and asks again", async () => {
    const r = await open();
    tap.after = editIt(r.id, "other@example.test");
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toMatchObject(
      { status: "changed", revision: 2 },
    );
    expect(await email()).toBe("old@example.test");
  });
});

describe("a store error never leaves as database text", () => {
  const DELETED_THREAD = "88888888-8888-4888-8888-888888888888";
  const secret = "secret@example.test";

  const noLeak = (out: unknown) => {
    const seen = JSON.stringify([out, logged.calls]);
    expect(seen).not.toContain("example.test");
    expect(seen).not.toMatch(/insert into|update "|params/i);
  };

  it("a deleted thread: typed failure, no row, nothing of the input in the answer or the log", async () => {
    const ctx = agent({ actor: { kind: "agent", threadId: DELETED_THREAD } });
    const out = await p.propose(ctx, "update_contact", {
      id: CONTACT,
      email: secret,
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "internal" },
    });
    noLeak(out);
    expect(logged.calls.length).toBeGreaterThan(0);
    expect(await db.select().from(proposals)).toEqual([]);
  });

  it("a lone surrogate: invalid_input, no row", async () => {
    const out = await p.propose(agent(), "update_contact", {
      id: CONTACT,
      notes: "a\ud800b",
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await db.select().from(proposals)).toEqual([]);
  });

  it.each([
    ["run", (id: string) => p.runProposal(web(), { id, revision: 1 })],
    [
      "edit",
      (id: string) =>
        p.editProposal(web(), { id, revision: 1, input: { id: CONTACT } }),
    ],
  ])("an id that is no uuid: %s gives not_found", async (_n, call) => {
    expect(await call("not-a-uuid")).toEqual({ status: "not_found" });
  });

  it("notes that grew before the approval: the new diff is too large, the row stays as it was", async () => {
    const r = await open({ id: CONTACT, notes: "short" });
    await db
      .update(contacts)
      .set({ notes: "x".repeat(40_000) })
      .where(eq(contacts.id, CONTACT));
    const out = await p.runProposal(web(), { id: r.id, revision: 1 });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await rowOf(r.id)).toMatchObject({
      status: "pending",
      revision: 1,
      diff: r.diff,
    });
    noLeak(out);
  });

  it("an edit that makes the proposal too large is refused and the row stays", async () => {
    const r = await open({ id: CONTACT, notes: "short" });
    const out = await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: { id: CONTACT, notes: "y".repeat(20_000) },
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });
});

describe("the size is the table's own formula", () => {
  const samples: [string, unknown][] = [
    [
      "a nested object with keys of different lengths",
      { bb: 1, a: [1, 2, { z: "x", yy: null }], ccc: { d: true } },
    ],
    ["Greek text", { notes: "Καλημέρα κόσμε", e: "é" }],
    ["escapes", { s: 'a"b\\c\n\t\u0001\u007f' }],
    ["numbers", { n: [0, -1, 1.5, 100000, 12345678901234] }],
    ["empty containers", { a: {}, b: [] }],
  ];
  it.each(samples)("%s: the same bytes as PostgreSQL", async (_n, v) => {
    const diff = { f: { before: "a", after: v === null ? null : "b" } };
    const res = await db.execute(sql`
      select octet_length(${JSON.stringify(v)}::jsonb::text)
        + octet_length(${JSON.stringify(diff)}::jsonb::text) as n`);
    const row = (res as unknown as { rows: { n: number }[] }).rows[0];
    expect(proposalBytes({ input: v, diff })).toBe(Number(row.n));
  });
});

describe("a new record whose card does not say how many lines it has", () => {
  it.each([
    ["every line named", { "lines.0.name": "A" }],
    ["a line with no name", { "lines.0.name": "A", "lines.1.quantity": "2" }],
  ])("is refused: %s", async (_case, lines) => {
    const create = createContactDef({
      facts: async (_ctx, _input, output) => (output ? lines : {}),
    } as Partial<Capability>);
    const q = createProposals(registryOf(create));

    const out = await q.propose(agent(), "create_contact", { name: "A" });

    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await db.select().from(proposals)).toEqual([]);
  });
});

describe("a number with an exponent", () => {
  // JavaScript prints 1e21 where PostgreSQL's jsonb prints every digit, so the formula cannot match.
  it.each([1e-300, 1e-7, 1e21])("%s: no size from the formula", (n) => {
    expect(proposalBytes({ input: { n }, diff: {} })).toBeUndefined();
    expect(proposalBytes({ input: { a: [n] }, diff: {} })).toBeUndefined();
  });

  it("over MCP an equal and another guess get the same answer", async () => {
    const ratio = defineCapability({
      name: "set_ratio",
      entity: "contact",
      operation: "update",
      effect: "write",
      title: "Set ratio",
      description: "Sets a ratio.",
      input: z.strictObject({ id: z.uuid(), ratio: z.number() }),
      output: z.object({ id: z.uuid() }),
      risk: "R1",
      permission: "books.write",
      surfaces: ["mcp"],
      facts: async () => ({ ratio: 1 }),
      handler: async (_ctx, { id }) => ({ id }),
    }) as Capability;
    const q = createProposals(registryOf(ratio));
    const mcp = ctxFor(db, { channel: "mcp" });
    const answer = (n: number) =>
      q.propose(mcp, "set_ratio", { id: CONTACT, ratio: n });
    const equal = await answer(1e21);
    expect(equal).toEqual(await answer(1e-7));
    expect(equal).toMatchObject({
      status: "failed",
      error: { code: "unavailable" },
    });
    expect(await db.select().from(proposals)).toEqual([]);
    expect((await answer(5)).status).toBe("pending");
  });
});

describe("an empty diff", () => {
  it("an edit that changes nothing is refused and the row stays", async () => {
    const r = await open();
    await db
      .update(contacts)
      .set({ defaultCurrency: "EUR" })
      .where(eq(contacts.id, CONTACT));
    const out = await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: { id: CONTACT, email: "old@example.test" },
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });
});

describe("every decision checks the state it needs", () => {
  const expire = (id: string) => () =>
    db
      .update(proposals)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(proposals.id, id));

  it("an expired proposal cannot be rejected and stays as it was", async () => {
    const r = await open();
    await expire(r.id)();
    expect(
      await reject(db)("reject_proposal", { id: r.id }, web()),
    ).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await rowOf(r.id)).toMatchObject({ status: "pending", note: null });
  });

  it("an edit that lost to the expiry is closed as expired", async () => {
    const r = await open();
    tap.after = expire(r.id);
    expect(
      await p.editProposal(web(), {
        id: r.id,
        revision: 1,
        input: { id: CONTACT, email: "e@example.test" },
      }),
    ).toEqual({ status: "closed", state: "expired" });
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });

  it.each(["done", "rejected"])(
    "a new message does not withdraw a proposal that is %s",
    async (state) => {
      const r = await open();
      if (state === "done")
        await p.runProposal(web(), { id: r.id, revision: 1 });
      else await reject(db)("reject_proposal", { id: r.id }, web());
      expect(await withdrawOpen(agent(), THREAD)).toBe(0);
      expect((await rowOf(r.id)).status).toBe(state);
    },
  );

  it("an edit by a role that may no longer see the write is refused", async () => {
    const own = { ...updateContact, permission: "self.manage" } as Capability;
    const q = createProposals(registryOf(own));
    const r = await q.propose(agent(), "update_contact", {
      id: CONTACT,
      email: "a@example.test",
    });
    if (r.status !== "pending") throw new Error("not pending");
    const acc = web();
    acc.principal = { ...acc.principal, role: "accountant" };
    expect(
      await q.editProposal(acc, {
        id: r.id,
        revision: 1,
        input: { id: CONTACT, email: "e@example.test" },
      }),
    ).toMatchObject({ status: "failed", error: { code: "forbidden" } });
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });

  it("an edit may not point at another record, also one that exists", async () => {
    const other = "99999999-9999-4999-8999-999999999990";
    await db
      .insert(contacts)
      .values({ id: other, orgId: ORG, displayName: "Other Ltd" });
    const r = await open();
    const out = await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: { id: other, email: "e@example.test" },
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });
});

describe("a web call with an agent actor never decides", () => {
  it.each([
    ["an agent", { kind: "agent", threadId: THREAD }],
    ["an MCP client", { kind: "mcp_client", clientId: "client-1" }],
    ["the system", { kind: "system", job: "test" }],
  ] as const)("%s as the actor cannot approve or edit", async (_n, actor) => {
    const r = await open();
    const ctx = { ...web(), actor } as ReturnType<typeof web>;
    const run = await p.runProposal(ctx, { id: r.id, revision: 1 });
    expect(run).toMatchObject({
      status: "failed",
      error: { code: "forbidden" },
    });
    const edit = await p.editProposal(ctx, {
      id: r.id,
      revision: 1,
      input: { id: CONTACT, email: "x@example.test" },
    });
    expect(edit).toMatchObject({
      status: "failed",
      error: { code: "forbidden" },
    });
    expect(await email()).toBe("old@example.test");
    expect(await rowOf(r.id)).toMatchObject({ status: "pending", revision: 1 });
  });
});

describe("another user or organisation", () => {
  it("gets not_found for run, edit, reject and get", async () => {
    const r = await open();
    await db.insert(organisations).values(
      testOrg({
        id: OTHER_ORG,
        name: "B",
        slug: "b",
        defaultCurrency: "EUR",
      }),
    );
    await db
      .insert(users)
      .values({ id: OTHER_USER, email: "b@example.test", name: "B" });
    const b = web();
    b.principal = {
      orgId: OTHER_ORG,
      userId: OTHER_USER,
      role: "owner",
      demo: false,
    };
    const sameOrg = web();
    sameOrg.principal = { ...sameOrg.principal, userId: OTHER_USER };
    for (const who of [b, sameOrg]) {
      expect(await p.runProposal(who, { id: r.id, revision: 1 })).toEqual({
        status: "not_found",
      });
      expect(
        await p.editProposal(who, {
          id: r.id,
          revision: 1,
          input: { id: CONTACT },
        }),
      ).toEqual({ status: "not_found" });
      expect((await reject(db)("reject_proposal", { id: r.id }, who)).ok).toBe(
        false,
      );
      expect(await withdrawOpen(who, THREAD)).toBe(0);
    }
    expect(await rowOf(r.id)).toMatchObject({ status: "pending" });
    expect(await email()).toBe("old@example.test");
  });
});

describe("Auto", () => {
  it("R1 runs at once with a row decided by auto; R2 and MCP wait", async () => {
    const done = await p.propose(auto(), "update_contact", {
      id: CONTACT,
      email: "auto@example.test",
    });
    expect(done.status).toBe("done");
    expect(await email()).toBe("auto@example.test");
    expect((await db.select().from(proposals))[0]).toMatchObject({
      status: "done",
      decidedBy: "auto",
    });
    const q = createProposals(registryOf(asR2));
    expect(
      (
        await q.propose(auto(), "update_contact", {
          id: CONTACT,
          email: "r2@example.test",
        })
      ).status,
    ).toBe("pending");
    const mcp = {
      ...ctxFor(db, { channel: "mcp" }),
      approvalMode: "auto" as const,
    };
    expect(
      (
        await p.propose(mcp, "update_contact", {
          id: CONTACT,
          email: "m@example.test",
        })
      ).status,
    ).toBe("pending");
    expect(await email()).toBe("auto@example.test");
  });
});

describe("the person who edits an MCP proposal is not the MCP client", () => {
  const mcp = () => ctxFor(db, { channel: "mcp" });
  const openMcp = async (notes = "n") => {
    const r = await p.propose(mcp(), "update_contact", {
      id: CONTACT,
      email: "mcp@example.test",
      notes,
    });
    if (r.status !== "pending") throw new Error(`not pending: ${r.status}`);
    return r;
  };

  it("a too large edit is refused and the good card stays", async () => {
    await db
      .update(contacts)
      .set({ notes: "s".repeat(20_000) })
      .where(eq(contacts.id, CONTACT));
    const r = await openMcp();
    const out = await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: {
        id: CONTACT,
        email: "mcp@example.test",
        notes: "d".repeat(10_000),
      },
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });

  it("an edit to nothing is refused", async () => {
    await db
      .update(contacts)
      .set({ defaultCurrency: "EUR", notes: "n" })
      .where(eq(contacts.id, CONTACT));
    const r = await openMcp();
    const out = await p.editProposal(web(), {
      id: r.id,
      revision: 1,
      input: { id: CONTACT, email: "old@example.test", notes: "n" },
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
    expect(await rowOf(r.id)).toMatchObject({ revision: 1, editedInput: null });
  });
});

describe("a failed run on a proposal that expired meanwhile", () => {
  it("reports the expiry, not the failure", async () => {
    const r = await open();
    control.fail = true;
    tap.after = () =>
      db
        .update(proposals)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(proposals.id, r.id));
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "expired",
    });
  });
});

describe("a crash after the commit", () => {
  const okAudits = async (id: string) =>
    (await db.select().from(auditEvents)).filter(
      (a) => a.approvalId === id && a.outcome === "ok",
    ).length;

  it("the write is done and the retry is closed as done, never a second write", async () => {
    const r = await open();
    control.hook = true;
    store.down = true;
    const out = await p.runProposal(web(), { id: r.id, revision: 1 });
    expect(out).toMatchObject({ status: "done", error: "external_failed" });
    expect(await email()).toBe("new@example.test");
    expect(await rowOf(r.id)).toMatchObject({ status: "done", error: null });
    store.down = false;
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "done",
    });
    expect(await okAudits(r.id)).toBe(1);
  });
});

describe("a proposal that expires during a run", () => {
  it("the run does not write and reports the expiry", async () => {
    const r = await open();
    tap.after = () =>
      db
        .update(proposals)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(proposals.id, r.id));
    expect(await p.runProposal(web(), { id: r.id, revision: 1 })).toEqual({
      status: "closed",
      state: "expired",
    });
    expect(await email()).toBe("old@example.test");
    expect((await rowOf(r.id)).status).toBe("pending");
    expect(
      (await db.select().from(auditEvents)).filter((a) => a.outcome === "ok"),
    ).toHaveLength(0);
  });
});

describe("what the card reads", () => {
  it("viewOf: tooLarge only for the marker diff; an unanswered expired row is expired", async () => {
    const r = await open();
    const row = await rowOf(r.id);
    expect(viewOf({ ...row, expired: false })).toMatchObject({
      status: "pending",
      tooLarge: false,
    });
    expect(
      viewOf({ ...row, diff: tooLargeDiff(), expired: false }),
    ).toMatchObject({ tooLarge: true });
    expect(viewOf({ ...row, expired: true }).status).toBe("expired");
  });

  it("an edit clears the error of a failed run", async () => {
    const r = await open();
    control.fail = true;
    await p.runProposal(web(), { id: r.id, revision: 1 });
    expect((await rowOf(r.id)).error).toBe("conflict");
    control.fail = false;
    expect(
      await p.editProposal(web(), {
        id: r.id,
        revision: 1,
        input: { id: CONTACT, email: "edited@example.test" },
      }),
    ).toMatchObject({ status: "edited", revision: 2 });
    expect(await rowOf(r.id)).toMatchObject({ revision: 2, error: null });
  });
});
