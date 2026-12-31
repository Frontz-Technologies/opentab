/**
 * Voiding an invoice that was sent: the cancel is queued in the same
 * transaction, and `get` shows what is known about each copy. As opentab_app
 * with two organisations. No tax authority is contacted: rows are written by
 * hand and nothing here calls an integration.
 */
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

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const { held } = vi.hoisted(() => ({ held: { db: undefined as unknown } }));
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        held.db as {
          transaction: (f: (t: never) => Promise<unknown>) => Promise<unknown>;
        }
      ).transaction(async (tx: never) => {
        await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});

import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import {
  contacts,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  jobOutbox,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const execute = createExecutor(
  defineRegistry(
    documentArea.entities,
    KINDS.flatMap((k) =>
      documentKindCapabilities(k, { surfaces: ["web", "agent", "mcp"] }),
    ) as never,
  ),
);

let db: Db;
let teardown: () => Promise<void>;
const client: Record<string, string> = {};

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
  const made = await db
    .insert(contacts)
    .values([
      { orgId: ORG, displayName: "Client A" },
      { orgId: OTHER, displayName: "Foreign client" },
    ])
    .returning();
  [client.a, client.other] = made.map((r) => r.id);
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(db as unknown as TestDatabase);
  try {
    return await fn();
  } finally {
    await asRole(db as unknown as TestDatabase, "opentab_app");
  }
}
type Out = Record<string, any>;
const run = (name: string, input: unknown, org = ORG, dryRun = false) => {
  const base = ctxFor(db);
  return execute(
    name,
    input,
    { ...base, principal: { ...base.principal, orgId: org } },
    { dryRun },
  );
};
async function ok(name: string, input: unknown, org = ORG): Promise<Out> {
  const r = await run(name, input, org);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Out }).data;
}
const sale = (contactId: string) => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  contactId,
  lines: [
    {
      name: "Work",
      quantity: "1",
      unitPrice: "100",
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
});
const invoice = async (org = ORG) =>
  (
    await ok(
      "create_issued_invoice",
      sale(org === ORG ? client.a : client.other),
      org,
    )
  ).id as string;

/** One attempt row, as the send job leaves it. */
const attempt = (
  orgId: string,
  documentId: string,
  over: Partial<typeof submissions.$inferInsert> = {},
) =>
  asOwner(() =>
    db.insert(submissions).values({
      orgId,
      documentId,
      countryCode: "GR",
      kind: "stub",
      status: STATUS.CONFIRMED,
      externalId: "MARK-1",
      qrUrl: "https://qr.example.test/1",
      attemptCount: 1,
      submittedAt: new Date("2026-03-11T10:00:00Z"),
      ...over,
    }),
  );
const outbox = () =>
  asOwner(() =>
    db
      .select({ orgId: jobOutbox.orgId, payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "send-document")),
  );
const clearOutbox = () =>
  asOwner(() =>
    db.delete(jobOutbox).where(eq(jobOutbox.queue, "send-document")),
  );
beforeEach(clearOutbox);

describe("voiding a sent invoice", () => {
  it("T-30 a confirmed copy: one cancel job for this document, org and user, and the notice until it is cancelled", async () => {
    const id = await invoice();
    await attempt(ORG, id);
    await ok("void_invoice", { id });
    expect(await outbox()).toEqual([
      {
        orgId: ORG,
        payload: { orgId: ORG, documentId: id, userId: USER, task: "cancel" },
      },
    ]);
    const shown = await ok("get_invoice", { id });
    expect(shown.status).toBe("void");
    expect(shown.notices).toContain("valid_at_tax_authority");
    expect(shown.submissions).toEqual([
      {
        integration: "stub",
        status: "confirmed",
        externalId: "MARK-1",
        qrUrl: "https://qr.example.test/1",
        errorCode: null,
        refusal: null,
        unclear: false,
        current: true,
        submittedAt: "2026-03-11T10:00:00.000Z",
      },
    ]);
  });

  it("a confirmed copy with a later refusal before sending: the copy still counts", async () => {
    const id = await invoice();
    await attempt(ORG, id, { createdAt: new Date("2026-03-11T10:00:00Z") });
    await attempt(ORG, id, {
      status: STATUS.FAILED,
      errorCode: "PARENT_NOT_CONFIRMED",
      attemptCount: 0,
      externalId: null,
      createdAt: new Date("2026-03-11T10:01:00Z"),
    });
    await ok("void_invoice", { id });
    expect(await outbox()).toHaveLength(1);
    const shown = await ok("get_invoice", { id });
    expect(shown.notices).toContain("valid_at_tax_authority");
    expect(shown.submissions.map((s: Out) => [s.status, s.current])).toEqual([
      ["failed", false],
      ["confirmed", true],
    ]);
  });

  it("T-30 a copy cancelled at the authority has no notice and needs no job", async () => {
    const id = await invoice();
    await attempt(ORG, id, { status: STATUS.CANCELLED });
    await ok("void_invoice", { id });
    expect(await outbox()).toEqual([]);
    const shown = await ok("get_invoice", { id });
    expect(shown.notices).not.toContain("valid_at_tax_authority");
    expect(shown.submissions[0].status).toBe("cancelled");
  });

  it("T-30 a cancel that was started and lost (cancelling) still shows the notice", async () => {
    const id = await invoice();
    await attempt(ORG, id, { status: STATUS.CANCELLING });
    await ok("void_invoice", { id });
    expect((await ok("get_invoice", { id })).notices).toContain(
      "valid_at_tax_authority",
    );
    expect(await outbox()).toHaveLength(1);
  });

  it("T-30 a send still running or unclear when the void comes: the cancel is queued", async () => {
    for (const over of [
      { status: STATUS.PENDING, attemptCount: 0, externalId: null },
      {
        status: STATUS.FAILED,
        errorCode: "SEND_UNCLEAR",
        externalId: null,
      },
    ]) {
      const id = await invoice();
      await attempt(ORG, id, over);
      await ok("void_invoice", { id });
      expect(
        (await outbox()).filter(
          (r) => (r.payload as { documentId: string }).documentId === id,
        ),
        JSON.stringify(over),
      ).toHaveLength(1);
      // Nobody knows yet whether a copy exists, and the notice says just that.
      const shown = await ok("get_invoice", { id });
      expect(shown.notices).toContain("maybe_valid_at_tax_authority");
      expect(shown.notices).not.toContain("valid_at_tax_authority");
      expect(shown.submissions[0].unclear).toBe(true);
    }
  });

  it("T-30 never sent, or refused with nothing out there: no job, no notice", async () => {
    const never = await invoice();
    const refused = await invoice();
    await attempt(ORG, refused, {
      status: STATUS.FAILED,
      errorCode: "NO_CREDENTIALS",
      attemptCount: 0,
      externalId: null,
    });
    for (const id of [never, refused]) {
      await ok("void_invoice", { id });
      const shown = await ok("get_invoice", { id });
      expect(shown.notices.join()).not.toContain("valid_at_tax_authority");
      expect(shown.submissions.map((s: Out) => s.unclear)).not.toContain(true);
    }
    expect(await outbox()).toEqual([]);
  });

  it("T-30 a send waiting in the queue does not stop the cancel", async () => {
    const id = await invoice();
    await attempt(ORG, id);
    await asOwner(() =>
      db.insert(jobOutbox).values({
        orgId: ORG,
        queue: "send-document",
        payload: { orgId: ORG, documentId: id, userId: USER, task: "send" },
      }),
    );
    await ok("void_invoice", { id });
    const tasks = (await outbox()).map(
      (r) => (r.payload as { task: string }).task,
    );
    expect(tasks.sort()).toEqual(["cancel", "send"]);
  });

  it("T-30 a cancel already waiting for this document is not queued a second time", async () => {
    const id = await invoice();
    await attempt(ORG, id);
    await asOwner(() =>
      db.insert(jobOutbox).values({
        orgId: ORG,
        queue: "send-document",
        payload: { orgId: ORG, documentId: id, userId: USER, task: "cancel" },
      }),
    );
    await ok("void_invoice", { id });
    expect(await outbox()).toHaveLength(1);
  });

  it("a dry run queues nothing", async () => {
    const id = await invoice();
    await attempt(ORG, id);
    const r = await run("void_invoice", { id }, ORG, true);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(await outbox()).toEqual([]);
    expect((await ok("get_invoice", { id })).status).toBe("issued");
  });

  it("a credit note is never cancelled this way, even with an attempt row", async () => {
    const made = await ok("create_issued_credit_note", {
      ...sale(client.a),
      lines: [{ name: "Back", quantity: "1", unitPrice: "10", taxes: [] }],
      reason: "return",
      credits: [],
    });
    await attempt(ORG, made.id);
    await ok("void_credit_note", { id: made.id });
    expect(await outbox()).toEqual([]);
  });

  it("another organisation: its invoice and copies are neither shown nor voided, and no job appears", async () => {
    const theirs = await invoice(OTHER);
    await attempt(OTHER, theirs);
    const get = await run("get_invoice", { id: theirs });
    const voided = await run("void_invoice", { id: theirs });
    expect([get.ok, voided.ok]).toEqual([false, false]);
    expect(await outbox()).toEqual([]);
    // As their own organisation the same call works and the job names them.
    await ok("void_invoice", { id: theirs }, OTHER);
    expect((await outbox()).map((r) => r.orgId)).toEqual([OTHER]);
    const mine = await invoice();
    expect((await ok("get_invoice", { id: mine })).submissions).toEqual([]);
  });
});
