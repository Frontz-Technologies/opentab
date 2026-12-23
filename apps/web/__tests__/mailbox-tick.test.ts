import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { systemRoleDb } from "./helpers/system-role-db";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { mailboxAccounts } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedMailboxAccount, seedMailboxSync } from "./helpers/mailbox-sync";
import { tickContext } from "./helpers/mailbox-tick-context";

const { dbHolder, queued, failFor } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  queued: [] as string[],
  failFor: { orgId: "" },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/system-pool", () => ({
  systemDb: () => systemRoleDb(dbHolder.current),
}));
vi.mock("@/lib/jobs", () => ({
  enqueueMailboxPoll: vi.fn(async (orgId: string) => {
    if (orgId === failFor.orgId) throw new Error("redis");
    queued.push(orgId);
  }),
}));

import {
  isMailboxDue,
  processMailboxTick,
  REFUSED_RETRY_MS,
} from "@/lib/mailbox/tick";
import { planMailboxPoll } from "@/lib/mailbox/request";

const requestMailboxPoll = async (orgId: string) =>
  (await planMailboxPoll(dbHolder.current, orgId, new Date())).outcome;

const NOW = new Date("2026-12-01T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const H = 60 * 60 * 1000;

describe("isMailboxDue", () => {
  const due = (
    lastError: string | null,
    lastStartedMsAgo: number | null,
    savedMsAgo = 100 * H,
  ) =>
    isMailboxDue(
      {
        savedAt: ago(savedMsAgo),
        lastStartedAt: lastStartedMsAgo === null ? null : ago(lastStartedMsAgo),
        lastError,
      },
      NOW,
    );

  it("polls a mailbox that never ran, ran fine, or failed in a way that may pass", () => {
    expect(due(null, null)).toBe(true);
    expect(due(null, 10 * 60_000)).toBe(true);
    for (const code of [
      "timeout",
      "connect_failed",
      "throttled",
      "handler_failed",
      "unknown",
      "folder_not_found",
    ]) {
      expect(due(code, 10 * 60_000)).toBe(true);
    }
  });

  it("tries a refused login once in six hours", () => {
    for (const code of ["auth_failed", "tls_failed"]) {
      expect(due(code, 10 * 60_000)).toBe(false);
      expect(due(code, REFUSED_RETRY_MS - 1000)).toBe(false);
      expect(due(code, REFUSED_RETRY_MS)).toBe(true);
    }
  });

  it("waits for a save after an unusable host or port", () => {
    for (const code of ["unsafe_host", "invalid_port", "not_configured"]) {
      expect(due(code, 100 * H)).toBe(false);
    }
  });

  it("runs at once after a save, whatever the last error was", () => {
    for (const code of [
      "auth_failed",
      "tls_failed",
      "unsafe_host",
      "invalid_port",
    ]) {
      expect(due(code, 10 * 60_000, 60_000)).toBe(true);
    }
  });
});

describe("processMailboxTick and requestMailboxPoll", () => {
  let teardown: () => Promise<void>;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(() => {
    queued.length = 0;
    failFor.orgId = "";
  });

  async function mailbox(
    over: {
      enabled?: boolean;
      error?: string | null;
      startedMsAgo?: number | null;
      savedMsAgo?: number;
    } = {},
  ) {
    n++;
    const db = dbHolder.current;
    const orgId = await seedOrg(db, `tick-${n}`);
    const account = {
      host: "mail.example.test",
      username: "u",
      passwordEncrypted: "x",
      enabled: over.enabled ?? true,
      updatedAt: new Date(Date.now() - (over.savedMsAgo ?? 100 * H)),
    };
    if (over.startedMsAgo === undefined) {
      await seedMailboxAccount(db, orgId, account);
    } else {
      await seedMailboxSync(db, orgId, {
        account,
        lastStartedAt:
          over.startedMsAgo === null
            ? null
            : new Date(Date.now() - over.startedMsAgo),
        lastError: over.error ?? null,
      });
    }
    return orgId;
  }

  it("queues the mailboxes that are due and no other", async () => {
    const fresh = await mailbox();
    const ran = await mailbox({ startedMsAgo: 11 * 60_000 });
    const off = await mailbox({ enabled: false });
    const refused = await mailbox({
      startedMsAgo: 11 * 60_000,
      error: "auth_failed",
    });
    const savedAfter = await mailbox({
      startedMsAgo: 11 * 60_000,
      error: "auth_failed",
      savedMsAgo: 60_000,
    });
    const badHost = await mailbox({
      startedMsAgo: 11 * 60_000,
      error: "unsafe_host",
    });
    await processMailboxTick(tickContext(dbHolder.current));
    expect(queued).toContain(fresh);
    expect(queued).toContain(ran);
    expect(queued).toContain(savedAfter);
    for (const skipped of [off, refused, badHost]) {
      expect(queued).not.toContain(skipped);
    }
  });

  it("does not let one mailbox that cannot be queued stop the others", async () => {
    const a = await mailbox();
    const b = await mailbox();
    failFor.orgId = a;
    const result = await processMailboxTick(tickContext(dbHolder.current));
    expect(queued).toContain(b);
    expect(queued).not.toContain(a);
    expect(result.due - result.queued).toBeGreaterThanOrEqual(1);
  });

  it("reads each organisation's sync state in its own scope", async () => {
    const a = await mailbox();
    const b = await mailbox({ enabled: false });
    const scopes: string[] = [];
    await processMailboxTick(tickContext(dbHolder.current, scopes));
    expect(scopes).toContain(a);
    expect(scopes).not.toContain(b);
    expect(new Set(scopes).size).toBe(scopes.length);
  });

  it("forgets a deleted mailbox", async () => {
    const orgId = await mailbox();
    await dbHolder.current
      .delete(mailboxAccounts)
      .where(eq(mailboxAccounts.orgId, orgId));
    await processMailboxTick(tickContext(dbHolder.current));
    expect(queued).not.toContain(orgId);
  });

  it("Read now queues at once after a refusal, but not twice within a minute", async () => {
    const orgId = await mailbox({
      startedMsAgo: 11 * 60_000,
      error: "auth_failed",
    });
    expect(await requestMailboxPoll(orgId)).toBe("queued");
    const running = await mailbox({ startedMsAgo: 10_000 });
    expect(await requestMailboxPoll(running)).toBe("too_soon");
    const off = await mailbox({ enabled: false });
    expect(await requestMailboxPoll(off)).toBe("not_configured");
    const none = await seedOrg(dbHolder.current, "tick-none");
    expect(await requestMailboxPoll(none)).toBe("not_configured");
  });
});
