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
  held: { db: undefined as unknown, noInput: false },
  stub: {
    kind: "stub",
    label: "Stub",
    externalIdPattern: /^[1-9][0-9]{0,18}$/,
    accountOf: () => "acct",
    findSent: undefined as unknown as ReturnType<typeof vi.fn>,
    cancel: undefined as unknown as ReturnType<typeof vi.fn>,
    submitCreditNote: undefined as unknown as ReturnType<typeof vi.fn>,
  },
}));
vi.mock("@/lib/country/submit-document", async (original) => {
  const real = await original<typeof import("@/lib/country/submit-document")>();
  return {
    ...real,
    lookupInput: (...a: Parameters<typeof real.lookupInput>) =>
      held.noInput ? Promise.resolve(null) : real.lookupInput(...a),
  };
});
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
vi.mock("@/lib/country/countries", async (original) => {
  const real = await original<typeof import("@/lib/country/countries")>();
  return {
    ...real,
    COUNTRIES: real.COUNTRIES.map((load) => () => ({
      ...load(),
      integrations: [stub],
    })),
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
import { getCountryProvider } from "@/lib/country";
import { cancelDocument } from "@/lib/country/cancel-document";
import { gateRetry } from "@/lib/country/retry-check";
import {
  applyResolution,
  prepareResolution,
  type Prepared,
} from "@/lib/country/resolve-submission";
import { submitDocument } from "@/lib/country/submit-document";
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
  stub.submitCreditNote = vi.fn();
  held.noInput = false;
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
type Seen = NonNullable<Prepared["seen"]> & { stale: boolean };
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
  stated: { status: STATUS.STATED, externalId: MARK },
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
beforeEach(() => asOwner(() => db.delete(inboundDocuments)));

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
        resolution: { by: USER, answer: "absent" },
      });
      expect(await trail(id)).toMatchObject([
        {
          userId: USER,
          payload: { kind: "invoice", answer: "absent", stored: "absent" },
        },
      ]);
    },
  );

  it("too soon: in the first 15 minutes after the send 'it is not there' is refused; a found copy and an older send are not held up", async () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
    const id = await invoice();
    await attempt(ORG, id, { ...STATES.unclear, updatedAt: minutesAgo(14) });
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "too_soon",
    );
    expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
    await asOwner(() =>
      db
        .update(submissions)
        .set({ updatedAt: minutesAgo(16) })
        .where(eq(submissions.documentId, id)),
    );
    await ok("resolve_send_invoice", say(id, "absent"));
    const soon = await invoice();
    await attempt(ORG, soon, { ...STATES.unclear, updatedAt: minutesAgo(1) });
    stub.findSent.mockResolvedValue({ state: "found", externalId: MARK });
    await ok("resolve_send_invoice", say(soon, "absent"));
    expect((await rows(soon))[0].status).toBe(STATUS.CONFIRMED);
  });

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
      confirmed: true,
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
      resolution: { answer: "absent" },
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

/** A record the sync stored for a MARK, linked to a document or not. */
const storeRecord = (documentId: string | null) =>
  db.insert(inboundDocuments).values({
    orgId: ORG,
    countryCode: "GR",
    kind: "mydata",
    externalRef: MARK,
    direction: "sale",
    documentId,
  } as never);

describe("It is there", () => {
  it.each(["present", "absent"])(
    "a source record with no link does not block the right MARK (%s)",
    async (answer) => {
      stub.findSent.mockResolvedValue({ state: "found", externalId: MARK });
      const id = await invoice();
      await attempt(ORG, id, STATES.unclear);
      await asOwner(() => storeRecord(null));
      await ok("resolve_send_invoice", say(id, answer, MARK));
      expect((await rows(id))[0]).toMatchObject({
        status: STATUS.CONFIRMED,
        externalId: MARK,
      });
    },
  );

  it("a source record without a link does not push a credit note to 'absent' either", async () => {
    const id = await creditNote();
    await attempt(ORG, id, STATES.unclear);
    await asOwner(() => storeRecord(null));
    await ok("resolve_send_credit_note", say(id, "present", MARK));
    expect((await rows(id))[0].status).toBe(STATUS.STATED);
  });

  it("a found MARK that another document holds is refused on 'absent' too, nothing is written", async () => {
    stub.findSent.mockResolvedValue({ state: "found", externalId: MARK });
    const holder = await invoice();
    await attempt(ORG, holder, { externalId: MARK });
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "mark_taken",
    );
    await asOwner(() => storeRecord(holder));
    await asOwner(() =>
      db.delete(submissions).where(eq(submissions.documentId, holder)),
    );
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "mark_linked_elsewhere",
    );
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      externalId: null,
    });
  });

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
      resolution: { by: USER, answer: "present" },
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
    await asOwner(() => storeRecord(other));
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("mark_linked_elsewhere");
    await asOwner(() =>
      db.delete(inboundDocuments).where(eq(inboundDocuments.orgId, ORG)),
    );
    const foreign = await invoice(OTHER);
    await attempt(OTHER, foreign, { externalId: MARK });
    await ok("resolve_send_invoice", say(id, "present", MARK));
  });

  it("without a lookup the MARK is only STATED by a person, and no cancel is queued for a void invoice", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await voidInvoice(id);
    stub.findSent.mockResolvedValue({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(id, "present", MARK));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.STATED,
      externalId: MARK,
      qrUrl: null,
    });
    expect((await rows(id))[0].requestJson).toMatchObject({
      resolution: { answer: "present" },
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
    expect(out).toMatchObject([{ ok: false }]);
    expect(stub.cancel).not.toHaveBeenCalled();
    expect((await rows(id))[0].status).toBe(STATUS.STATED);
  });

  it("a complete 'not found' during a cancel is not final: the notice stays, cancel again stays possible", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    await voidInvoice(id);
    await cancelDocument(
      { orgId: ORG, documentId: id, userId: USER },
      { inOrg },
    );
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
    });
    expect((await ok("get_invoice", { id })).notices).toContain(
      "maybe_valid_at_tax_authority",
    );
    await ok("cancel_copy_invoice", { id });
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

describe("a MARK only stated by a person (STATED) is never taken for confirmed", () => {
  const stated = async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.stated);
    return id;
  };
  const withLookup = (answer: object) =>
    stub.findSent.mockResolvedValue(answer);

  it("get, the list and the notices say 'stated', never 'confirmed'", async () => {
    const id = await stated();
    expect((await ok("get_invoice", { id })).submissions).toMatchObject([
      { status: "stated", unclear: true, current: true },
    ]);
    const { number } = await ok("get_invoice", { id });
    const listed = await ok("search_invoices", { query: number });
    expect(listed.items).toMatchObject([{ id, copyStatus: "stated" }]);
    await voidInvoice(id);
    const { notices } = await ok("get_invoice", { id });
    expect(notices).toContain("maybe_valid_at_tax_authority");
    expect(notices).not.toContain("valid_at_tax_authority");
  });

  it("no cancel goes out, however old the row is, and the row stays", async () => {
    const id = await stated();
    await voidInvoice(id);
    const out = await cancelDocument(
      { orgId: ORG, documentId: id, userId: USER },
      { inOrg },
    );
    expect(out).toMatchObject([{ ok: false }]);
    expect(stub.cancel).not.toHaveBeenCalled();
    expect(stub.findSent).not.toHaveBeenCalled();
    expect((await rows(id))[0].status).toBe(STATUS.STATED);
    expect(await refused("cancel_copy_invoice", { id })).toBe(
      "mark_unverified",
    );
  });

  it("a credit note against a parent that is only STATED is refused, nothing is sent", async () => {
    const parent = await stated();
    const credit = await ok("create_issued_credit_note", {
      ...sale(client.a),
      reason: "return",
      credits: [{ documentId: parent }],
    });
    await clearOutbox();
    const out = await submitDocument(
      { orgId: ORG, documentId: credit.id, userId: USER },
      { inOrg },
    );
    expect(out).toMatchObject([
      { ok: false, errorCode: "PARENT_NOT_CONFIRMED" },
    ]);
    expect(stub.submitCreditNote).not.toHaveBeenCalled();
  });

  it("a lookup that finds the MARK later turns it into confirmed, with its QR address", async () => {
    const id = await stated();
    withLookup({
      state: "found",
      externalId: MARK,
      qrUrl: "https://qr.example.test/q",
    });
    await ok("resolve_send_invoice", say(id, "present", MARK));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: MARK,
      qrUrl: "https://qr.example.test/q",
    });
  });

  it("a lookup that finds another MARK wins over the stated one", async () => {
    const id = await stated();
    withLookup({ state: "found", externalId: "4000099" });
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "4000099",
    });
  });

  it("only a complete 'not found' lets the person take the statement back", async () => {
    const id = await stated();
    withLookup({ state: "not_found" });
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("not_at_authority");
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_ABSENT_CONFIRMED",
    });
  });

  it("without a lookup answer 'it is not there' is refused for a stated MARK", async () => {
    const id = await stated();
    withLookup({ state: "unknown", stuck: true });
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "mark_unverified",
    );
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.STATED,
      externalId: MARK,
    });
  });

  it("a mistyped MARK can be corrected where no lookup can answer; it stays stated", async () => {
    const credit = await creditNote();
    await attempt(ORG, credit, STATES.unclear);
    await ok("resolve_send_credit_note", say(credit, "present", "999"));
    await ok("resolve_send_credit_note", say(credit, "present", MARK));
    expect((await rows(credit))[0]).toMatchObject({
      status: STATUS.STATED,
      externalId: MARK,
    });
    const id = await stated();
    withLookup({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(id, "present", "4000077"));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.STATED,
      externalId: "4000077",
    });
    withLookup({ state: "unknown" });
    expect(
      await refused("resolve_send_invoice", say(id, "present", MARK)),
    ).toBe("lookup_failed");
  });

  it("withdrawing a MARK clears it and its QR address, so it cannot be matched later", async () => {
    const id = await invoice();
    await attempt(ORG, id, {
      ...STATES.stated,
      qrUrl: "https://qr.example.test/x",
    });
    withLookup({ state: "not_found" });
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_ABSENT_CONFIRMED",
      externalId: null,
      qrUrl: null,
    });
    const other = await invoice();
    await attempt(ORG, other, STATES.unclear);
    withLookup({ state: "unknown", stuck: true });
    await ok("resolve_send_invoice", say(other, "present", MARK));
  });
});

describe("a send starts only from a state known as safe", () => {
  const SAFE = [STATUS.FAILED, STATUS.FAILED_PERMANENT, STATUS.CANCELLED];
  // 99: a status added later is refused until someone says it is safe.
  const ALL = [...Object.values(STATUS), 99];
  const gate = (id: string, canCheck = true) =>
    inOrg({ orgId: ORG, userId: null }, (tx) =>
      gateRetry(tx, ORG, { documentId: id }, "stub", canCheck, new Date()),
    );
  const answered = {
    errorCode: "MYDATA_REJECTED",
    responseJson: { rejected: true },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("sends when there is no attempt at all", async () => {
    expect((await gate(await invoice())).action).toBe("send");
  });

  it.each(ALL.flatMap((s) => [0, 1].map((n) => [s, n] as const)))(
    "status %i with %i attempts",
    async (status, attemptCount) => {
      const id = await invoice();
      await attempt(ORG, id, { ...answered, status, attemptCount });
      expect((await gate(id)).action).toBe(
        SAFE.includes(status as never) ? "send" : "refuse",
      );
    },
  );

  it("an older confirmed attempt refuses a send, whatever came after it", async () => {
    for (const newer of [STATES.refused, STATES.cancelled, STATES.unclear]) {
      const id = await invoice();
      await attempt(ORG, id, STATES.confirmed);
      await attempt(ORG, id, {
        ...newer,
        createdAt: new Date("2026-03-12T10:00:00Z"),
        updatedAt: new Date("2026-03-12T10:00:00Z"),
      });
      expect((await gate(id)).action).toBe("refuse");
    }
  });

  it("a lost answer is checked where a lookup exists, and refused where none does", async () => {
    for (const st of [STATES.unclear, STATES.staleRunning]) {
      const id = await invoice();
      await attempt(ORG, id, st);
      expect((await gate(id, false)).action).toBe("refuse");
      expect((await gate(id)).action).toBe("check");
    }
  });
});

describe("a lookup is skipped only where the integration has none", () => {
  it("an integration without a lookup leaves the answer to the person", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    (stub as { findSent?: unknown }).findSent = undefined;
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id))[0].errorCode).toBe("SEND_ABSENT_CONFIRMED");
  });

  it.each(["absent", "present"])(
    "missing credentials are refused, not skipped (%s)",
    async (answer) => {
      const id = await invoice();
      await attempt(ORG, id, STATES.unclear);
      const off = (isActive: boolean) =>
        asOwner(() =>
          db
            .update(countryIntegrationCredentials)
            .set({ isActive })
            .where(eq(countryIntegrationCredentials.orgId, ORG)),
        );
      await off(false);
      try {
        expect(
          await refused("resolve_send_invoice", say(id, answer, MARK)),
        ).toBe("no_credentials");
      } finally {
        await off(true);
      }
      expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
    },
  );

  it("an integration the country no longer has is refused", async () => {
    const id = await invoice();
    await attempt(ORG, id, { ...STATES.unclear, kind: "gone" });
    expect(
      await refused("resolve_send_invoice", {
        ...say(id, "absent"),
        integration: "gone",
      }),
    ).toBe("unknown_integration");
    expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
  });

  it("a lookup with no input to ask with is refused", async () => {
    const id = await invoice();
    await attempt(ORG, id, STATES.unclear);
    held.noInput = true;
    expect(await refused("resolve_send_invoice", say(id, "absent"))).toBe(
      "no_lookup_input",
    );
    expect(stub.findSent).not.toHaveBeenCalled();
    expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
  });
});

describe("the lock re-reads what the lookup judged", () => {
  const apply = (
    id: string,
    prepared: Awaited<ReturnType<typeof prepareResolution>>,
  ) =>
    inOrg({ orgId: ORG, userId: null }, (tx) =>
      applyResolution(
        tx,
        {
          orgId: ORG,
          documentId: id,
          integration: "stub",
          kind: "invoice",
          answer: "absent",
          userId: USER,
          now: new Date(),
        },
        prepared,
      ),
    );
  it.each([
    ["state", (s: Seen) => ({ ...s, status: STATUS.PENDING })],
    [
      "updated_at",
      (s: Seen) => ({ ...s, updatedAt: new Date(s.updatedAt.getTime() + 1) }),
    ],
    ["staleness", (s: Seen) => ({ ...s, stale: !s.stale })],
  ])(
    "another %s than prepared: changed_elsewhere, nothing written",
    async (_n, tamper) => {
      const id = await invoice();
      await attempt(ORG, id, STATES.unclear);
      const prepared = await prepareResolution(
        { orgId: ORG, documentId: id, integration: "stub" },
        { inOrg, providerOf: getCountryProvider },
      );
      await expect(
        apply(id, { ...prepared, seen: tamper(prepared.seen!) }),
      ).rejects.toMatchObject({ reason: "changed_elsewhere" });
      expect((await rows(id))[0].errorCode).toBe("SEND_UNCLEAR");
    },
  );
});

describe("issued elsewhere, other organisations, rights", () => {
  it("an externally issued document is refused by all three", async () => {
    const id = await creditNote({ issuer: "external" }, "invoice");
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
  });

  it("an imported invoice of OpenTab's is ours to settle: the issuer alone decides", async () => {
    const id = await creditNote({ origin: "import" }, "invoice");
    await attempt(ORG, id, STATES.unclear);
    await ok("resolve_send_invoice", say(id, "absent"));
    expect((await rows(id))[0]).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_ABSENT_CONFIRMED",
    });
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
