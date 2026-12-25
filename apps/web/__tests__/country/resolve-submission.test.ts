/**
 * A person settles a send that stayed unclear ("it is not there", "it is there
 * with this MARK"), and asks again for the cancel of a void invoice. One row of
 * the case table per state of the newest attempt. As opentab_app with two
 * organisations. The integration is a stub: no tax authority is contacted.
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
const { held, stub } = vi.hoisted(() => ({
  held: { db: undefined as unknown },
  stub: {
    kind: "stub",
    label: "Stub",
    externalIdPattern: /^[1-9][0-9]{0,18}$/,
    accountOf: () => "acct",
    findSent: undefined as unknown as ReturnType<typeof vi.fn>,
    cancel: undefined as unknown as ReturnType<typeof vi.fn>,
  },
}));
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
vi.mock("@/lib/country", async (orig) => {
  const real = await orig<typeof import("@/lib/country")>();
  return {
    ...real,
    getCountryProvider: (code: string | null) => ({
      ...real.getCountryProvider(code),
      code: code ?? "ZZ",
      integrations: [stub],
    }),
  };
});
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import { and, eq } from "drizzle-orm";
import {
  activities,
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  inboundDocuments,
  jobOutbox,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books";
import { createExecutor, defineRegistry, registry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { submissionCapabilities } from "@/lib/capabilities/areas/documents/submissions";
import { cancelDocument } from "@/lib/country/cancel-document";
import { storeOutcome } from "@/lib/country/submit-outcome";
import { inOrg } from "@/lib/tenancy";
import { DEMO_LIMITS } from "@/lib/permissions/demo-limits";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, USER, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const TAX_ID = "099999999";
const MARK = "400001234567890";
const caps = [
  ...KINDS.flatMap((k) =>
    documentKindCapabilities(k, { surfaces: ["web", "agent", "mcp"] }),
  ),
  ...submissionCapabilities(["web", "agent", "mcp"]),
];
const execute = createExecutor(
  defineRegistry(documentArea.entities, caps as never),
);

let db: Db;
let teardown: () => Promise<void>;
const client: Record<string, string> = {};

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  await db.insert(organisations).values({
    id: OTHER,
    name: "Other",
    slug: "other",
    defaultCurrency: "EUR",
    countryCode: "GR",
    taxId: TAX_ID,
  });
  await db
    .update(organisations)
    .set({ countryCode: "GR", taxId: TAX_ID })
    .where(eq(organisations.id, ORG));
  await db.insert(countryIntegrationCredentials).values(
    [ORG, OTHER].map((orgId) => ({
      orgId,
      countryCode: "GR",
      kind: "stub",
      configJson: {},
      isActive: true,
    })),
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
beforeEach(() => {
  stub.findSent = vi.fn().mockResolvedValue({ state: "not_found" });
  stub.cancel = vi.fn();
  return asRole(db as unknown as TestDatabase, "opentab_app");
});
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
const run = (
  name: string,
  input: unknown,
  over: Parameters<typeof ctxFor>[1] = {},
  org = ORG,
) => {
  const base = ctxFor(db, over);
  return execute(name, input, {
    ...base,
    principal: { ...base.principal, orgId: org },
  });
};
async function ok(name: string, input: unknown, org = ORG): Promise<Out> {
  const r = await run(name, input, {}, org);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Out }).data;
}
/** The reason word of a refusal; fails when the call was accepted. */
async function refused(name: string, input: unknown, org = ORG) {
  const r = (await run(name, input, {}, org)) as Out;
  expect(r.ok, JSON.stringify(r)).toBe(false);
  return (r.error.issues?.[0]?.message ?? r.error.code) as string;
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
const voidInvoice = async (id: string, org = ORG) => {
  await ok("void_invoice", { id }, org);
  await clearOutbox();
};

const SENT_AS = {
  sentIssuer: { taxId: TAX_ID, country: "GR", account: "acct" },
};
const OLD = new Date("2026-03-11T10:00:00.000Z");
/** The newest-attempt states of the case table. */
const STATES = {
  unclear: {
    status: STATUS.FAILED,
    errorCode: "SEND_UNCLEAR",
    externalId: null,
  },
  staleRunning: { status: STATUS.PENDING, attemptCount: 0, externalId: null },
  running: {
    status: STATUS.PENDING,
    attemptCount: 0,
    externalId: null,
    updatedAt: new Date(),
    createdAt: new Date(),
  },
  confirmed: { status: STATUS.CONFIRMED },
  cancelling: { status: STATUS.CANCELLING },
  cancelled: { status: STATUS.CANCELLED },
  refused: {
    status: STATUS.FAILED,
    errorCode: "MYDATA_REJECTED",
    externalId: null,
    responseJson: { rejected: true },
  },
  preflight: {
    status: STATUS.FAILED,
    errorCode: "NO_CREDENTIALS",
    attemptCount: 0,
    externalId: null,
  },
};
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
      externalId: "7001",
      attemptCount: 1,
      requestJson: SENT_AS,
      createdAt: OLD,
      updatedAt: OLD,
      submittedAt: OLD,
      ...over,
    }),
  );
const rows = (documentId: string) =>
  asOwner(() =>
    db.select().from(submissions).where(eq(submissions.documentId, documentId)),
  );
const outbox = () =>
  asOwner(() =>
    db
      .select({ payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(eq(jobOutbox.queue, "send-document")),
  );
const clearOutbox = () =>
  asOwner(() =>
    db.delete(jobOutbox).where(eq(jobOutbox.queue, "send-document")),
  );
const trail = (id: string) =>
  asOwner(() =>
    db
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.entityId, id),
          eq(activities.type, "document.submission_resolved"),
        ),
      ),
  );
beforeEach(clearOutbox);
// One MARK belongs to one document: every test starts with no attempts.
beforeEach(() => asOwner(() => db.delete(submissions)));

const say = (id: string, answer: string, externalId?: string) => ({
  id,
  integration: "stub",
  answer,
  externalId,
});

describe("It is not there", () => {
  const NOT_UNCLEAR = [
    ["no attempt", undefined],
    ["a preflight refusal only", STATES.preflight],
    ["confirmed", STATES.confirmed],
    ["cancelled", STATES.cancelled],
    ["refused by the authority", STATES.refused],
  ] as const;
  it.each(NOT_UNCLEAR)(
    "refused when the newest attempt is %s",
    async (_n, st) => {
      const id = await invoice();
      if (st) await attempt(ORG, id, st);
      expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
        "not_unclear",
      );
      expect(stub.findSent).not.toHaveBeenCalled();
      expect((await rows(id)).map((r) => r.status)).toEqual(
        st ? [st.status] : [],
      );
    },
  );

  it("a confirmed attempt wins over a newer unclear one (the one rule of currentCopies)", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.confirmed);
    await attempt(ORG, id, {
      ...STATES.unclear,
      createdAt: new Date("2026-03-12T10:00:00Z"),
      updatedAt: new Date("2026-03-12T10:00:00Z"),
    });
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "not_unclear",
    );
  });

  it("refused while a send runs, and while a cancel runs", async () => {
    const a = await invoice();
    await attempt(ORG, a, STATES.running);
    expect(await refused("resolve_send_invoice", say(a, "absent"))).toBe(
      "send_running",
    );
    const b = await invoice();
    await attempt(ORG, b, STATES.cancelling);
    expect(await refused("resolve_send_invoice", say(b, "absent"))).toBe(
      "cancel_running",
    );
    for (const id of [a, b]) {
      expect((await rows(id))[0].requestJson).toEqual(SENT_AS);
    }
  });

  it.each([
    ["unclear", STATES.unclear],
    ["a send older than 15 minutes", STATES.staleRunning],
  ])(
    "%s: the attempt stays, attempt_count is 1, who and when are kept",
    async (_n, st) => {
      const id = await invoice();
      await attempt(ORG, id, st);
      await ok("resolve_send_invoice", say(id, "absent"));
      const [row, ...rest] = await rows(id);
      expect(rest).toEqual([]);
      expect(row).toMatchObject({
        status: STATUS.FAILED,
        errorCode: "SEND_ABSENT_CONFIRMED",
        attemptCount: 1,
      });
      expect(row.requestJson).toMatchObject({
        ...SENT_AS,
        resolution: { by: USER, answer: "absent", verified: true },
      });
      expect(await trail(id)).toMatchObject([
        {
          userId: USER,
          payload: { kind: "invoice", answer: "absent", stored: "absent" },
        },
      ]);
    },
  );

  it("an older unclear attempt is judged when only a preflight refusal follows it", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await attempt(ORG, id, {
      ...STATES.preflight,
      createdAt: new Date("2026-03-12T10:00:00Z"),
      updatedAt: new Date("2026-03-12T10:00:00Z"),
    });
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id)).map((r) => r.errorCode).sort()).toEqual([
      "NO_CREDENTIALS",
      "SEND_ABSENT_CONFIRMED",
    ]);
  });

  it("a lookup that finds it wins over the person: confirmed with its MARK, nothing sent again", async () => {
    stub.findSent.mockResolvedValue({
      state: "found",
      externalId: MARK,
      qrUrl: "https://qr.example.test/q",
    });
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: "https://qr.example.test/q",
      errorCode: null,
      attemptCount: 1,
    });
    expect((await trail(id))[0].payload).toMatchObject({
      answer: "absent",
      stored: "present",
      verified: true,
    });
  });

  it("a lookup that cannot answer refuses; a doubt no lookup can settle leaves it to the person", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    stub.findSent.mockResolvedValue({ state: "unknown" });
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "lookup_failed",
    );
    stub.findSent.mockRejectedValue(new Error("down"));
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "lookup_failed",
    );
    expect((await rows(id))[0].status).toBe(STATUS.FAILED);
    expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
    stub.findSent.mockResolvedValue({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id))[0].requestJson).toMatchObject({
      resolution: { answer: "absent", verified: false },
    });
  });

  it("a credit note has no lookup: the person's word is all there is", async () => {
    const id = await creditNote();
    await attempt(ORG, id, STATES.unclear);
    await ok("resolve_send_credit_note", say(id, "absent"));
    expect(stub.findSent).not.toHaveBeenCalled();
    expect((await rows(id))[0].errorCode).toBe("SEND_ABSENT_CONFIRMED");
  });

  it("the invoice capability does not answer for a credit note", async () => {
    const id = await creditNote();
    await attempt(ORG, id, STATES.unclear);
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "not_found",
    );
  });
});

describe("It is there", () => {
  it.each([
    ["no attempt", undefined, "not_unclear"],
    ["a preflight refusal only", STATES.preflight, "not_unclear"],
    ["running", STATES.running, "send_running"],
    ["confirmed", STATES.confirmed, "not_unclear"],
    ["cancelling", STATES.cancelling, "cancel_running"],
    ["cancelled", STATES.cancelled, "not_unclear"],
    ["refused", STATES.refused, "not_unclear"],
  ] as const)("%s: refused as %s", async (_n, st, reason) => {
    const id = await invoice();
    if (st) await attempt(ORG, id, st);
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe(reason);
    expect(await rows(id)).toHaveLength(st ? 1 : 0);
    expect((await rows(id)).map((r) => r.externalId)).not.toContain(MARK);
  });

  it("the MARK is checked by lookup: the same one is stored as confirmed with its QR address", async () => {
    stub.findSent.mockResolvedValue({
      state: "found",
      externalId: MARK,
      qrUrl: "https://qr.example.test/q",
    });
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await ok("resolve_send_invoice", say(id, "present", MARK));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: "https://qr.example.test/q",
      attemptCount: 1,
    });
    expect((await rows(id))[0].requestJson).toMatchObject({
      resolution: { by: USER, answer: "present", verified: true },
    });
  });

  it("another document's MARK, a document the authority does not hold, and a failed lookup are refused", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    stub.findSent.mockResolvedValue({ state: "found", externalId: "4000099" });
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("mark_mismatch");
    stub.findSent.mockResolvedValue({ state: "not_found" });
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("not_at_authority");
    stub.findSent.mockResolvedValue({ state: "unknown" });
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("lookup_failed");
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      externalId: null,
    });
  });

  it("a MARK that does not fit the authority's shape is refused", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    for (const bad of ["0", "0123", "abc", "1".repeat(20), undefined]) {
      expect(
        await refused("resolve_send_invoice", say(id, "present", bad)),
      ).toMatch(/mark_invalid|invalid_input/);
    }
    expect((await rows(id))[0].externalId).toBeNull();
  });

  it("a MARK another attempt or a source record of the organisation holds is refused; another organisation's does not matter", async () => {
    const other = await invoice();
    await attempt(ORG, other, { externalId: MARK });
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    stub.findSent.mockResolvedValue({ state: "unknown", stuck: true });
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("mark_taken");
    await asOwner(() =>
      db.delete(submissions).where(eq(submissions.documentId, other)),
    );
    await asOwner(() =>
      db.insert(inboundDocuments).values({
        orgId: ORG,
        countryCode: "GR",
        kind: "mydata",
        externalRef: MARK,
        direction: "sale",
      } as never),
    );
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("mark_taken");
    await asOwner(() =>
      db.delete(inboundDocuments).where(eq(inboundDocuments.orgId, ORG)),
    );
    const foreign = await invoice(OTHER);
    await attempt(OTHER, foreign, { externalId: MARK });
    await ok("resolve_send_invoice", say(id, "present", MARK));
  });

  it("without a lookup the MARK is stored as stated by a person, and no cancel is queued for a void invoice", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await voidInvoice(id);
    stub.findSent.mockResolvedValue({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(id, "present", MARK));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: null,
    });
    expect((await rows(id))[0].requestJson).toMatchObject({
      resolution: { answer: "present", verified: false },
    });
    expect(await outbox()).toEqual([]);
  });

  it("a MARK the lookup confirmed on a void invoice queues the cancel in the same step", async () => {
    stub.findSent.mockResolvedValue({ state: "found", externalId: MARK });
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await voidInvoice(id);
    await ok("resolve_send_invoice", say(id, "present", MARK));
    expect(await outbox()).toEqual([
      { payload: { orgId: ORG, documentId: id, userId: USER, task: "cancel" } },
    ]);
  });
});

describe("a stated MARK is never cancelled by the system", () => {
  it("the cancel job refuses a MARK nobody checked and calls nothing", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    stub.findSent.mockResolvedValue({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(id, "present", MARK));
    await voidInvoice(id);
    const out = await cancelDocument(
      { orgId: ORG, documentId: id, userId: USER },
      { inOrg },
    );
    expect(out).toMatchObject([{ ok: false, errorCode: "MARK_UNVERIFIED" }]);
    expect(stub.cancel).not.toHaveBeenCalled();
  });

  it("a complete 'not found' during a cancel is a final state: the notice ends", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await voidInvoice(id);
    await cancelDocument(
      { orgId: ORG, documentId: id, userId: USER },
      { inOrg },
    );
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_ABSENT_CONFIRMED",
    });
    expect((await ok("get_invoice", { id })).notices).toEqual([]);
  });
});

describe("a late answer of the send is stored, never dropped", () => {
  it("after 'it is not there' the MARK is kept", async () => {
    const doc = await invoice();
    await attempt(ORG, doc, STATES.unclear);
    await ok("resolve_send_invoice", say(doc, "absent"));
    const [row] = await rows(doc);
    const out = await asOwner(() =>
      storeOutcome(
        db,
        ORG,
        { submissionId: row.id, documentId: doc, token: OLD, issuer: null },
        { ok: true, externalId: MARK },
        undefined,
        async () => {},
      ),
    );
    expect(out).toBe("stored");
    expect((await rows(doc))[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      errorCode: null,
    });
  });
  it("a MARK the authority gave replaces one a person stated, and a checked one is never replaced", async () => {
    const doc = await invoice();
    await attempt(ORG, doc, STATES.unclear);
    stub.findSent.mockResolvedValue({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(doc, "present", "999"));
    const [row] = await rows(doc);
    const call = (token: Date) =>
      asOwner(() =>
        storeOutcome(
          db,
          ORG,
          { submissionId: row.id, documentId: doc, token, issuer: null },
          { ok: true, externalId: MARK },
          undefined,
          async () => {},
        ),
      );
    expect(await call(OLD)).toBe("stored");
    expect((await rows(doc))[0].externalId).toBe(MARK);
    expect(await call(OLD)).toBe("taken");
  });
  it("a late answer for a void invoice asks the caller to cancel the copy", async () => {
    const doc = await invoice();
    await attempt(ORG, doc, STATES.unclear);
    await ok("resolve_send_invoice", say(doc, "absent"));
    await voidInvoice(doc);
    const [row] = await rows(doc);
    const out = await asOwner(() =>
      storeOutcome(
        db,
        ORG,
        { submissionId: row.id, documentId: doc, token: OLD, issuer: null },
        { ok: true, externalId: MARK },
        undefined,
        async () => {},
      ),
    );
    expect(out).toBe("voided");
  });
});

describe("Cancel again", () => {
  it.each([
    ["no attempt", undefined],
    ["a preflight refusal only", STATES.preflight],
    ["cancelled", STATES.cancelled],
    ["refused", STATES.refused],
  ] as const)("a void invoice with %s: nothing to cancel", async (_n, st) => {
    const id = await invoice();
    if (st) await attempt(ORG, id, st);
    await voidInvoice(id);
    expect(await refused("cancel_copy_invoice", { id })).toBe(
      "nothing_to_cancel",
    );
    expect(await outbox()).toEqual([]);
  });

  it.each([
    ["running", STATES.running],
    ["unclear", STATES.unclear],
    ["confirmed", STATES.confirmed],
    ["cancelling", STATES.cancelling],
  ] as const)(
    "a void invoice with a send %s: one cancel is queued, two clicks give one",
    async (_n, st) => {
      const id = await invoice();
      await attempt(ORG, id, st);
      await voidInvoice(id);
      await ok("cancel_copy_invoice", { id });
      await ok("cancel_copy_invoice", { id });
      expect(await outbox()).toEqual([
        {
          payload: { orgId: ORG, documentId: id, userId: USER, task: "cancel" },
        },
      ]);
    },
  );

  it("a document that is not void has nothing to cancel", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.confirmed);
    expect(await refused("cancel_copy_invoice", { id })).toBe(
      "nothing_to_cancel",
    );
  });

  it("a MARK nobody checked is refused", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    stub.findSent.mockResolvedValue({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(id, "present", MARK));
    await voidInvoice(id);
    expect(await refused("cancel_copy_invoice", { id })).toBe(
      "mark_unverified",
    );
  });

  it("the notice ends when a person states the result", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await voidInvoice(id);
    expect((await ok("get_invoice", { id })).notices).toContain(
      "maybe_valid_at_tax_authority",
    );
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await ok("get_invoice", { id })).notices).toEqual([]);
    expect(await refused("cancel_copy_invoice", { id })).toBe(
      "nothing_to_cancel",
    );
  });
});

describe("issued elsewhere, other organisations, rights", () => {
  it("an imported or externally issued document is refused by all three", async () => {
    for (const over of [
      { issuer: "external" as const },
      { origin: "import" as const },
    ]) {
      const id = await creditNote(over, "invoice");
      await attempt(ORG, id, STATES.unclear);
      expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
        "external_document",
      );
      expect(
        await refused("resolve_send_invoice", say(id, "present", MARK)),
      ).toBe("external_document");
      expect(await refused("cancel_copy_invoice", { id })).toMatch(
        /external_document|nothing_to_cancel/,
      );
      expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
    }
  });

  it("another organisation's id is not found, and nothing changes", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await voidInvoice(id);
    for (const [name, input] of [
      ["resolve_send_invoice", say(id, "absent")],
      ["resolve_send_invoice", say(id, "present", MARK)],
      ["cancel_copy_invoice", { id }],
    ] as const) {
      expect(await refused(name, input, OTHER)).toBe("not_found");
    }
    expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
    expect(await outbox()).toEqual([]);
    expect(stub.findSent).not.toHaveBeenCalled();
  });

  it("books.write is needed, the assistant and connected apps are not offered it, the demo account is refused", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    const asReader = (await run("resolve_send_invoice", say(id, "absent"), {
      role: "accountant",
    })) as Out;
    expect(asReader.ok).toBe(false);
    expect(asReader.error.code).toBe("forbidden");
    for (const channel of ["agent", "mcp"] as const) {
      const r = (await run("cancel_copy_invoice", { id }, { channel })) as Out;
      expect(r.ok, channel).toBe(false);
    }
    for (const name of [
      "resolve_send_invoice",
      "resolve_send_credit_note",
      "cancel_copy_invoice",
    ]) {
      expect(DEMO_LIMITS.capabilities.refused).toContain(name);
      const def = submissionCapabilities(["web", "agent", "mcp"]).find(
        (c) => c.name === name,
      )!;
      expect(registry.capabilities.map((c) => c.name)).toContain(name);
      expect(def.surfaces).toEqual(["web"]);
      expect(def.permission).toBe("books.write");
    }
    expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
  });

  it("a sale issued elsewhere cannot be voided through the capability", async () => {
    const id = await creditNote({ issuer: "external" }, "invoice", "issued");
    expect(await refused("void_invoice", { id })).toBe("external_document");
  });
});

/** A hand-written sale document; the capability tests need no lines for it. */
async function creditNote(
  over: Partial<typeof documents.$inferInsert> = {},
  kind: "credit_note" | "invoice" = "credit_note",
  status = "issued",
) {
  const [doc] = await asOwner(() =>
    db
      .insert(documents)
      .values({
        orgId: ORG,
        kind,
        direction: "sale",
        typeCode: kind === "invoice" ? "380" : "381",
        origin: "manual",
        issuer: "opentab",
        status,
        number: `N-${Math.random().toString(36).slice(2, 10)}`,
        ...(kind === "credit_note" && { reason: "return" }),
        contactId: client.a,
        issueDate: "2026-02-10",
        currencyCode: "EUR",
        exchangeRate: "1",
        amountsMode: "computed",
        ...over,
      })
      .returning({ id: documents.id }),
  );
  return doc.id;
}
