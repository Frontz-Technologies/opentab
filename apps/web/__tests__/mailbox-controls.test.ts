import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  mailboxAccounts,
  connectorSyncStates,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedMailboxSync } from "./helpers/mailbox-sync";

// Read now, Re-read, Pause and Resume, and Import anyway: owner or admin
// only, always inside the session's organisation.

const { dbHolder, getSessionMock, queued, queueDown } = vi.hoisted(() => ({
  queueDown: { on: false },
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  queued: [] as string[],
}));

vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs")>()),
  enqueueMailboxPoll: vi.fn(async (orgId: string) => {
    if (queueDown.on) throw new Error("queue not reachable");
    queued.push(orgId);
  }),
}));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(
    async (orgId: string, sha: string) => `${orgId}/sources/${sha}.pdf`,
  ),
  getFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { importNotInvoiceFile } from "@/app/(app)/settings/integrations/mailbox/import-actions";
import {
  readMailboxNow,
  rereadMailboxFolder,
  setMailboxEnabled,
} from "@/app/(app)/settings/integrations/mailbox/control-actions";
import { capabilityReason } from "@/components/forms/capability-error";
import type { CapabilityResult } from "@/lib/capabilities";
import { saveMailbox } from "./helpers/mailbox-save";
import {
  ignoreStagedSource,
  listNotInvoiceSources,
  NOT_INVOICE_REASON,
  stageSourceFile,
} from "@/lib/documents";

/** "ok", the fixed reason of a refusal, or its error code. */
const out = async (call: Promise<CapabilityResult<unknown>>) => {
  const r = await call;
  return r.ok ? "ok" : (capabilityReason(r.error) ?? r.error.code);
};

const NIL = "00000000-0000-4000-8000-000000000000";
const form = {
  preset: "custom" as const,
  host: "imap.acme-books.test",
  port: 993,
  security: "tls" as const,
  username: "robot@acme-books.test",
  password: "p@ss-w0rd",
  folder: "Invoices",
  enabled: true,
  maxAgeDays: 30,
};

describe("mailbox controls", () => {
  let teardown: () => Promise<void>;
  let n = 0;

  const asRole = (role: string, orgId: string) =>
    getSessionMock.mockResolvedValue({
      user: { id: "u1", name: "U", email: "u@example.test" },
      org: { id: orgId },
      role,
    });

  async function newOrgWithMailbox(): Promise<string> {
    n++;
    const [org] = await dbHolder.current
      .insert(organisations)
      .values({ name: `Org ${n}`, slug: `mbx-ctl-${n}` })
      .returning();
    await saveMailbox(dbHolder.current, org.id, form);
    return org.id;
  }

  const account = async (orgId: string) =>
    (
      await dbHolder.current
        .select()
        .from(mailboxAccounts)
        .where(eq(mailboxAccounts.orgId, orgId))
    )[0];

  async function stageNotInvoice(orgId: string): Promise<string> {
    n++;
    const buffer = Buffer.from(`%PDF-1.7 newsletter ${n}`);
    const sha = createHash("sha256").update(buffer).digest("hex");
    const staged = await stageSourceFile(orgId, {
      buffer,
      name: "news.pdf",
      mimeType: "application/pdf",
      externalRef: `ref-${n}#${sha}`.slice(0, 255),
      mailDate: "2026-03-09",
    });
    if (staged.kind !== "staged") throw new Error("not staged");
    await ignoreStagedSource(
      orgId,
      staged.inboundDocumentId,
      NOT_INVOICE_REASON,
    );
    return staged.inboundDocumentId;
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = "ab".repeat(32);
    getSessionMock.mockReset();
    queued.length = 0;
  });

  it("refuses members, accountants and signed-out callers", async () => {
    const orgId = await newOrgWithMailbox();
    for (const role of ["member", "accountant"]) {
      asRole(role, orgId);
      expect(await out(readMailboxNow())).toBe("forbidden");
      expect(await out(rereadMailboxFolder())).toBe("forbidden");
      expect(await out(setMailboxEnabled(false))).toBe("forbidden");
      expect(await importNotInvoiceFile({ inboundDocumentId: NIL })).toEqual({
        ok: false,
        code: "forbidden",
      });
    }
    getSessionMock.mockResolvedValue(null);
    await expect(setMailboxEnabled(false)).rejects.toThrow("Unauthorized");
    expect((await account(orgId)).enabled).toBe(true);
    expect(queued).toEqual([]);
  });

  it("pauses and resumes without touching the password or the destination", async () => {
    const orgId = await newOrgWithMailbox();
    asRole("admin", orgId);
    const before = await account(orgId);
    expect(await out(setMailboxEnabled(false))).toBe("ok");
    const paused = await account(orgId);
    expect(paused.enabled).toBe(false);
    expect(paused.passwordEncrypted).toBe(before.passwordEncrypted);
    expect(paused.host).toBe(before.host);
    expect(paused.folder).toBe("Invoices");
    const pausedAt = paused.updatedAt.getTime();
    // The action stamps `new Date()`: move the clock instead of sleeping.
    vi.useFakeTimers({ toFake: ["Date"], now: pausedAt + 5_000 });
    try {
      expect(await out(setMailboxEnabled(true))).toBe("ok");
    } finally {
      vi.useRealTimers();
    }
    const resumed = await account(orgId);
    expect(resumed.enabled).toBe(true);
    // The stale-notice grace day counts from this time.
    expect(resumed.updatedAt.getTime()).toBeGreaterThan(pausedAt);
    expect(await out(setMailboxEnabled("yes"))).toBe("invalid_input");
  });

  it("answers with a translated code when the queue does not take the job", async () => {
    const orgId = await newOrgWithMailbox();
    asRole("owner", orgId);
    queueDown.on = true;
    try {
      expect(await out(readMailboxNow())).toBe("unavailable");
    } finally {
      queueDown.on = false;
    }
    expect(queued).toEqual([]);
  });

  it("reads now once a minute, and not for a paused mailbox", async () => {
    const orgId = await newOrgWithMailbox();
    asRole("owner", orgId);
    expect(await out(readMailboxNow())).toBe("ok");
    expect(queued).toEqual([orgId]);
    const acc = await account(orgId);
    await seedMailboxSync(dbHolder.current, orgId, {
      accountId: acc.id,
      lastStartedAt: new Date(),
    });
    expect(await out(readMailboxNow())).toBe("too_soon");
    await setMailboxEnabled(false);
    expect(await out(readMailboxNow())).toBe("not_configured");
  });

  it("a refused re-read does not start the one-minute wait", async () => {
    n++;
    const [org] = await dbHolder.current
      .insert(organisations)
      .values({ name: `Org ${n}`, slug: `mbx-ctl-${n}` })
      .returning();
    asRole("owner", org.id);
    expect(await out(rereadMailboxFolder())).toBe("not_configured");
    expect(await out(rereadMailboxFolder())).toBe("not_configured");
    await saveMailbox(dbHolder.current, org.id, form);
    expect(await out(rereadMailboxFolder())).toBe("ok");
    expect(await out(rereadMailboxFolder())).toBe("too_soon");
  });

  it("does not re-read a paused mailbox, and keeps its cursor", async () => {
    const orgId = await newOrgWithMailbox();
    const acc = await account(orgId);
    await seedMailboxSync(dbHolder.current, orgId, {
      accountId: acc.id,
      cursorJson: { uid: 9 },
    });
    asRole("owner", orgId);
    await setMailboxEnabled(false);
    expect(await out(rereadMailboxFolder())).toBe("not_configured");
    const [state] = await dbHolder.current
      .select()
      .from(connectorSyncStates)
      .where(eq(connectorSyncStates.orgId, orgId));
    expect(state.cursorJson).toEqual({ uid: 9 });
    await setMailboxEnabled(true);
    expect(await out(rereadMailboxFolder())).toBe("ok");
  });

  it("re-reads: clears the cursor and the mails given up, of its own org only", async () => {
    const mine = await newOrgWithMailbox();
    const theirs = await newOrgWithMailbox();
    const seed = async (orgId: string) => {
      const acc = await account(orgId);
      await seedMailboxSync(dbHolder.current, orgId, {
        accountId: acc.id,
        cursorJson: { uid: 9 },
        lastCountsJson: { received: 1, givenUp: [{ reason: "x", name: "" }] },
      });
      return acc.id;
    };
    const myAcc = await seed(mine);
    const theirAcc = await seed(theirs);
    asRole("owner", mine);
    expect(await out(rereadMailboxFolder())).toBe("ok");
    expect(await out(rereadMailboxFolder())).toBe("too_soon");
    const state = async (orgId: string, id: string) =>
      (
        await dbHolder.current
          .select()
          .from(connectorSyncStates)
          .where(eq(connectorSyncStates.connector, `mailbox:${id}`))
      ).find((r) => r.orgId === orgId)!;
    expect((await state(mine, myAcc)).cursorJson).toBeNull();
    // The given-up mails go; the skipped-files list restarts empty.
    expect((await state(mine, myAcc)).lastCountsJson).toEqual({
      received: 1,
      recentSkipped: [],
    });
    expect((await state(theirs, theirAcc)).cursorJson).toEqual({ uid: 9 });
  });

  it("imports a not-invoice file once, and never another org's file", async () => {
    const orgA = await seedOrg(dbHolder.current, "ctl-import-a");
    const orgB = await seedOrg(dbHolder.current, "ctl-import-b");
    const id = await stageNotInvoice(orgA);
    asRole("owner", orgB);
    expect(await importNotInvoiceFile({ inboundDocumentId: id })).toEqual({
      ok: false,
      code: "not_found",
    });
    expect((await listNotInvoiceSources(orgA)).map((r) => r.id)).toEqual([id]);

    asRole("admin", orgA);
    expect(await importNotInvoiceFile({ inboundDocumentId: id })).toEqual({
      ok: true,
    });
    expect(await importNotInvoiceFile({ inboundDocumentId: id })).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(await listNotInvoiceSources(orgA)).toEqual([]);
    expect(await importNotInvoiceFile({ inboundDocumentId: "nope" })).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(await importNotInvoiceFile({ inboundDocumentId: NIL })).toEqual({
      ok: false,
      code: "not_found",
    });
  });
});
