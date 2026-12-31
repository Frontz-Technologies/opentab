import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { sendEmail, enqueue, logged, hashed, flags } = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  enqueue: vi.fn(),
  logged: [] as unknown[],
  hashed: [] as string[],
  flags: { releaseFails: false, probe: null as null | (() => Promise<string>) },
}));

// The password hash runs outside the transaction: the probe sees whether
// another query can run while the hash is made.
vi.mock("better-auth/crypto", async (original) => {
  const actual = await original<typeof import("better-auth/crypto")>();
  return {
    ...actual,
    hashPassword: async (p: string) => {
      if (flags.probe) hashed.push(await flags.probe());
      return actual.hashPassword(p);
    },
  };
});
vi.mock("@/lib/accountant-package", async (original) => {
  const actual = await original<typeof import("@/lib/accountant-package")>();
  return {
    ...actual,
    releaseEmailSlot: (...args: Parameters<typeof actual.releaseEmailSlot>) =>
      flags.releaseFails
        ? Promise.reject(new Error("release down"))
        : actual.releaseEmailSlot(...args),
  };
});

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email", () => ({
  sendEmail,
  isEmailConfigured: () => true,
}));
vi.mock("@/lib/jobs", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  enqueue,
}));
vi.mock("@/lib/logging", async (original) => {
  const actual = await original<typeof import("@/lib/logging")>();
  const record = (...args: unknown[]) => void logged.push(args);
  return {
    ...actual,
    createLogger: () => ({
      info: record,
      warn: record,
      error: record,
      debug: record,
    }),
  };
});

import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  accountantPackages,
  activities,
  auditEvents,
  idempotencyKeys,
  jobOutbox,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { seedReadyPackage } from "../helpers/share-fixture";
import { ctxFor, ORG, setupDb, USER } from "../helpers/capability-fixtures";

const SHARE = { expiryDays: 7, maxDownloads: 5 };

let db: Db;
let teardown: () => Promise<void>;
beforeAll(async () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.test";
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
});
afterAll(() => teardown());
beforeEach(async () => {
  logged.length = 0;
  hashed.length = 0;
  flags.releaseFails = false;
  flags.probe = null;
  sendEmail.mockReset().mockResolvedValue(undefined);
  enqueue.mockReset().mockResolvedValue({ id: "job" });
  await db.execute(sql`delete from audit_event`);
  await db.execute(sql`delete from activities`);
  await db.execute(sql`delete from job_outbox`);
});

const pkgRow = async (id: string) =>
  (
    await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, id))
  )[0];
const audit = (capability: string) =>
  db.select().from(auditEvents).where(eq(auditEvents.capability, capability));

async function newShare() {
  const pkg = await seedReadyPackage(db as never, { orgId: ORG, userId: USER });
  const res = await execute(
    "create_accountant_share_link",
    { packageId: pkg.id, ...SHARE },
    ctxFor(db),
  );
  if (!res.ok) throw new Error(res.error.code);
  return { pkg, share: res.data };
}

describe("start_accountant_package_build", () => {
  it("is ok when the queue refuses the send: the outbox still has the row", async () => {
    enqueue.mockRejectedValueOnce(new Error("redis down"));
    const result = await execute(
      "start_accountant_package_build",
      { period: "2026-01" },
      ctxFor(db),
    );
    expect(result.ok).toBe(true);
    expect(await db.select().from(jobOutbox)).toHaveLength(1);
  });

  it("saves the package and the job together, then tries the queue at once", async () => {
    const r = await execute(
      "start_accountant_package_build",
      { period: "2026-06" },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [job] = await db.select().from(jobOutbox);
    expect(job.payload).toEqual({ orgId: ORG, packageId: r.data.id });
    expect(enqueue).toHaveBeenCalledWith(
      "build-accountant-package",
      { orgId: ORG, packageId: r.data.id },
      { jobId: job.id },
    );
  });

  it("saves neither a package nor a job for a month that has not begun", async () => {
    const r = await execute(
      "start_accountant_package_build",
      { period: "2026-09" },
      ctxFor(db),
    );
    expect(!r.ok && r.error.code).toBe("invalid_input");
    expect(await db.select().from(jobOutbox)).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("a dry run saves nothing and queues nothing", async () => {
    const r = await execute(
      "start_accountant_package_build",
      { period: "2026-05" },
      ctxFor(db),
      { dryRun: true },
    );
    expect(r.ok && r.dryRun).toBe(true);
    expect(await db.select().from(jobOutbox)).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("the shared demo account", () => {
  it.each([
    "create_accountant_share_link",
    "email_accountant_share_link",
  ] as const)(
    "is refused %s: no link is made, nothing is sent",
    async (name) => {
      const pkg = await seedReadyPackage(db as never, {
        orgId: ORG,
        userId: USER,
      });
      const ctx = ctxFor(db);
      const r = await execute(
        name,
        { packageId: pkg.id, ...SHARE },
        { ...ctx, principal: { ...ctx.principal, demo: true } },
      );
      expect(r).toMatchObject({
        ok: false,
        error: {
          code: "forbidden",
          issues: [{ path: "reason", message: "demo" }],
        },
      });
      expect((await pkgRow(pkg.id)).shareTokenHash).toBeNull();
    },
  );
});

describe("accountant share link", () => {
  it("a refused role changes nothing and leaves one audit row", async () => {
    const pkg = await seedReadyPackage(db as never, {
      orgId: ORG,
      userId: USER,
    });
    const r = await execute(
      "create_accountant_share_link",
      { packageId: pkg.id, ...SHARE },
      ctxFor(db, { role: "accountant" }),
    );
    expect(!r.ok && r.error.code).toBe("forbidden");
    expect((await pkgRow(pkg.id)).shareTokenHash).toBeNull();
    expect(
      (await audit("create_accountant_share_link")).map((e) => e.outcome),
    ).toEqual(["forbidden"]);
  });

  it("refuses a key: the answer holds a secret and is never stored", async () => {
    const pkg = await seedReadyPackage(db as never, {
      orgId: ORG,
      userId: USER,
    });
    const r = await execute(
      "create_accountant_share_link",
      { packageId: pkg.id, ...SHARE },
      ctxFor(db, { idempotencyKey: randomUUID() }),
    );
    expect(!r.ok && r.error.code).toBe("invalid_input");
    expect(await db.select().from(idempotencyKeys)).toEqual([]);
    expect((await pkgRow(pkg.id)).shareTokenHash).toBeNull();
  });

  it("a failed send gives the slot back and audits ok, then external_failed", async () => {
    const { pkg, share } = await newShare();
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    const r = await execute(
      "email_accountant_share_link",
      {
        id: pkg.id,
        token: share.token,
        recipient: "acc@example.test",
        confirmed: true,
      },
      ctxFor(db),
    );
    expect(!r.ok && r.error.code).toBe("external_failed");
    const emailed = await db
      .select()
      .from(activities)
      .where(eq(activities.type, "accountant_package.share_emailed"));
    expect(emailed).toEqual([]);
    expect(
      (await audit("email_accountant_share_link")).map((e) => e.outcome).sort(),
    ).toEqual(["external_failed", "ok"]);
  });

  it("the token and the password reach no audit row, log, key row or event", async () => {
    const { pkg, share } = await newShare();
    const send = {
      id: pkg.id,
      token: share.token,
      recipient: "acc@example.test",
      confirmed: true,
    };
    await execute("email_accountant_share_link", send, ctxFor(db));
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    await execute("email_accountant_share_link", send, ctxFor(db));
    const again = await execute(
      "create_accountant_share_link",
      { packageId: pkg.id, ...SHARE },
      ctxFor(db, { idempotencyKey: randomUUID() }),
    );
    // A secret that exists must not be stored, so check every one issued.
    const secrets = [share.token, share.password];
    if (again.ok) secrets.push(again.data.token, again.data.password);
    await execute("revoke_accountant_share_link", { id: pkg.id }, ctxFor(db));

    const stored = JSON.stringify([
      await db.select().from(auditEvents),
      await db.select().from(idempotencyKeys),
      await db.select().from(activities),
      logged,
    ]);
    for (const secret of secrets) expect(stored).not.toContain(secret);
    // The control: the same dump does hold what must be there.
    expect(stored).toContain("email_accountant_share_link");
    expect(stored).toContain("accountant_package.share_created");
  });

  it("makes the password hash before the transaction opens", async () => {
    const pkg = await seedReadyPackage(db as never, {
      orgId: ORG,
      userId: USER,
    });
    // Inside a transaction the single test connection is busy, so a second
    // query would wait; outside one it answers at once.
    flags.probe = () =>
      Promise.race([
        db.execute(sql`select 1`).then(() => "outside"),
        new Promise<string>((r) => setTimeout(() => r("inside"), 300)),
      ]);
    const r = await execute(
      "create_accountant_share_link",
      { packageId: pkg.id, ...SHARE },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect(hashed).toEqual(["outside"]);
  });

  it("writes the share email in the organisation's language", async () => {
    const { pkg, share } = await newShare();
    const send = {
      id: pkg.id,
      token: share.token,
      recipient: "acc@example.test",
      confirmed: true,
    };
    await execute("email_accountant_share_link", send, ctxFor(db));
    await execute(
      "email_accountant_share_link",
      { ...send, recipient: "other@example.test" },
      ctxFor(db, { locale: "el" }),
    );
    const [en, el] = sendEmail.mock.calls.map(
      (c) => c[0] as { subject: string },
    );
    expect(en.subject).not.toMatch(/[Α-ω]/);
    expect(el.subject).toMatch(/[Α-ω]/);
  });

  it("logs a slot that could not be given back, and still answers external_failed", async () => {
    const { pkg, share } = await newShare();
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    flags.releaseFails = true;
    const r = await execute(
      "email_accountant_share_link",
      {
        id: pkg.id,
        token: share.token,
        recipient: "acc@example.test",
        confirmed: true,
      },
      ctxFor(db),
    );
    expect(!r.ok && r.error.code).toBe("external_failed");
    expect(JSON.stringify(logged)).toContain("share email slot not released");
  });
});
