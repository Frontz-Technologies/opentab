/**
 * A void that crosses a send, on real PostgreSQL as opentab_app: the copy ends
 * cancelled, or a cancel job is queued, in every order. A third connection
 * holds the document row until every call waits (forced overlap). The
 * integration is a stub: no tax authority is contacted. Runs only with
 * TENANCY_PG=1; CI fails the file without it.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  jobOutbox,
  organisations,
  users,
} from "@opentab/db/schema";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { inOrg } from "@/lib/tenancy";
import { ctxFor } from "../helpers/capability-fixtures";
import { backendPid, waitingBehind } from "../helpers/pg-waiters";

const enabled = process.env.TENANCY_PG === "1";
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

const { getProviderMock } = vi.hoisted(() => ({ getProviderMock: vi.fn() }));
vi.mock("@/lib/country", async (original) => ({
  ...(await original<typeof import("@/lib/country")>()),
  getCountryProvider: getProviderMock,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
vi.stubGlobal(
  "fetch",
  vi.fn(() => {
    throw new Error("a real host was called");
  }),
);

import { processSendDocument } from "@/lib/worker/send-document";

// Own ids: other PostgreSQL test files use the fixed ones at the same time.
const ORG = randomUUID();
const USER = randomUUID();
const PASSWORD = "tenancy-pg-test";
const ROLE = `void_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;
let owner: ReturnType<typeof createDb>;
let pool: ReturnType<typeof createDb>;
let contactId: string;

const execute = createExecutor(
  defineRegistry(
    documentArea.entities,
    documentKindCapabilities("invoice", {
      surfaces: ["web", "agent", "mcp"],
    }) as never,
  ),
);
const call = (name: string, input: unknown) => {
  const base = ctxFor(pool as unknown as Db, {
    channel: "web",
    idempotencyKey: randomUUID(),
  });
  return execute(name, input, {
    ...base,
    principal: { ...base.principal, orgId: ORG, userId: USER },
  });
};
const job = (documentId: string, task: "send" | "cancel") =>
  processSendDocument(
    { orgId: ORG, documentId, userId: USER, task },
    { inOrg: (fn, o) => inOrg({ orgId: ORG, userId: o?.userId }, fn) },
  );
const submit = vi.fn();
const cancel = vi.fn();

async function invoice(): Promise<string> {
  const r = await call("create_issued_invoice", {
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
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: { id: string } }).data.id;
}
const copies = (id: string) =>
  owner.select().from(submissions).where(eq(submissions.documentId, id));
const cancelJobs = async (id: string) =>
  (await owner.select().from(jobOutbox)).filter(
    (r) =>
      (r.payload as { documentId?: string; task?: string }).documentId === id &&
      (r.payload as { task?: string }).task === "cancel",
  );

/** Holds the document row from a third connection until `n` calls wait behind it. */
async function overlapped<T>(
  id: string,
  n: number,
  start: () => Promise<T>,
): Promise<T> {
  let started!: Promise<T>;
  await owner.transaction(async (tx) => {
    await tx.execute(sql`select id from document where id = ${id} for update`);
    const pid = await backendPid(tx);
    started = start();
    await vi.waitFor(
      async () =>
        expect(await waitingBehind(owner, pid)).toBeGreaterThanOrEqual(n),
      { timeout: 15_000, interval: 50 },
    );
  });
  return started;
}

describe.skipIf(!enabled)("a void that crosses a send", () => {
  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "pg-test-secret";
    owner = createDb(process.env.DATABASE_URL!, { max: 2 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    pool = createDb(url.toString(), { max: 8 });
    await owner.insert(organisations).values({
      id: ORG,
      name: "Org",
      slug: `void-${ORG}`,
      timeZone: "Europe/Athens",
      countryCode: "GR",
      defaultCurrency: "EUR",
    });
    await owner
      .insert(users)
      .values({ id: USER, email: `void-${USER}@example.test`, name: "User" });
    [{ id: contactId }] = await owner
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client" })
      .returning({ id: contacts.id });
    await owner.insert(countryIntegrationCredentials).values({
      orgId: ORG,
      countryCode: "GR",
      kind: "stub",
      configJson: {},
      isActive: true,
    });
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "stub",
          label: "Stub",
          requiresCredentials: false,
          submit,
          cancel,
        },
      ],
    });
  });

  afterAll(async () => {
    await owner.delete(organisations).where(eq(organisations.id, ORG));
    await owner.delete(users).where(eq(users.id, USER));
    await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("T-30 a void and a send waiting on the same row: in either order no copy is left valid without a cancel, and the integration is called once at most", async () => {
    submit.mockReset().mockResolvedValue({ ok: true, externalId: "MARK-1" });
    cancel.mockReset().mockResolvedValue({ ok: true });
    const id = await invoice();
    const [voided] = await overlapped(id, 2, () =>
      Promise.all([call("void_invoice", { id }), job(id, "send")]),
    );
    expect(voided.ok, JSON.stringify(voided)).toBe(true);
    expect(submit.mock.calls.length).toBeLessThanOrEqual(1);
    const rows = await copies(id);
    const queued = await cancelJobs(id);
    if (rows.length === 0) {
      // The void came first: the send was refused and there is nothing to cancel.
      expect(queued).toHaveLength(0);
      expect(submit).not.toHaveBeenCalled();
    } else {
      expect(rows).toHaveLength(1);
      // Cancelled, or still confirmed with its cancel job waiting: never valid and unseen.
      expect(
        rows[0].status === STATUS.CANCELLED ||
          (rows[0].status === STATUS.CONFIRMED && queued.length === 1),
        JSON.stringify({ status: rows[0].status, queued: queued.length }),
      ).toBe(true);
    }
  }, 30_000);

  it("T-30 a void while the call is out: the send cancels its own copy, the queued cancel finds it done, and the integration cancels once", async () => {
    cancel.mockReset().mockResolvedValue({ ok: true });
    let answer!: () => void;
    submit.mockReset().mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ ok: true, externalId: "MARK-2" });
        }),
    );
    const id = await invoice();
    const sending = job(id, "send");
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1), {
      timeout: 15_000,
    });
    const voided = await call("void_invoice", { id });
    expect(voided.ok, JSON.stringify(voided)).toBe(true);
    expect(await cancelJobs(id)).toHaveLength(1);
    answer();
    const out = await sending;
    expect(out.map((r) => r.ok)).toEqual([false, true]);
    expect((await copies(id))[0].status).toBe(STATUS.CANCELLED);
    expect(await job(id, "cancel")).toEqual([]);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("T-30 two cancel jobs for one copy waiting on the row: one cancel call; the other is tried again later and then ends with nothing to do", async () => {
    submit.mockReset().mockResolvedValue({ ok: true, externalId: "MARK-3" });
    cancel.mockReset().mockResolvedValue({ ok: true });
    const id = await invoice();
    await job(id, "send");
    await call("void_invoice", { id });
    const settled = await overlapped(id, 2, () =>
      Promise.allSettled([job(id, "cancel"), job(id, "cancel")]),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(settled.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = settled.find((r) => r.status === "rejected") as
      PromiseRejectedResult | undefined;
    expect(String(lost?.reason)).toMatch(/not cancelled yet/);
    expect(await job(id, "cancel")).toEqual([]);
    expect((await copies(id))[0].status).toBe(STATUS.CANCELLED);
  }, 30_000);
});
