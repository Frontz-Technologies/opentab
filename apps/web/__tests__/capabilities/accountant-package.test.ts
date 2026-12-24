import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { sendEmail, enqueue, logged } = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  enqueue: vi.fn(),
  logged: [] as unknown[],
}));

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
});
