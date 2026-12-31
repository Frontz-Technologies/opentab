import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages, activities } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";
import { seedReadyPackage } from "./helpers/share-fixture";

const { dbHolder, sessionRef, sendEmailMock, emailConfigured } = vi.hoisted(
  () => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    sessionRef: { current: null as unknown },
    sendEmailMock: vi.fn(),
    emailConfigured: { value: true },
  }),
);

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => sessionRef.current,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
  currentTraceId: () => undefined,
}));
vi.mock("@/lib/email", () => ({
  sendEmail: sendEmailMock,
  isEmailConfigured: () => emailConfigured.value,
}));

import * as actions from "@/app/(app)/accountant/share-actions";
import { shareErrorKey } from "@/app/(app)/accountant/share-error";

const { createShareLink, revokeShareLink, emailShareLink, getShareActivity } =
  actions;

/** The message key the screen shows for a refused call, null when it worked. */
const refusal = (r: {
  ok: boolean;
  error?: Parameters<typeof shareErrorKey>[0];
}) => (r.error ? shareErrorKey(r.error) : null);

type Seed = Awaited<ReturnType<typeof seedOrgWithUser>>;

describe("share actions", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let a: Seed;
  let b: Seed;

  let current: Seed;
  let orgCount = 0;
  const as = (org: Seed, role = "owner", name = "Acme") => {
    current = org;
    sessionRef.current = {
      user: { id: org.userId, locale: "en", name: "U", email: "u@x.test" },
      org: { id: org.orgId, name },
      role,
    };
  };

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.test";
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    a = await seedOrgWithUser(db, "act-a");
    b = await seedOrgWithUser(db, "act-b");
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    sendEmailMock.mockReset();
    sendEmailMock.mockResolvedValue(undefined);
    emailConfigured.value = true;
    as(a);
  });

  async function newShare(org: Seed = current) {
    const pkg = await seedReadyPackage(db, org);
    const res = await createShareLink({
      packageId: pkg.id,
      expiryDays: 7,
      maxDownloads: 5,
    });
    if (!res.ok) throw new Error(res.error.code);
    return { pkg, res: res.data };
  }

  it("throws without a session", async () => {
    sessionRef.current = null;
    await expect(
      createShareLink({ packageId: "x", expiryDays: 7, maxDownloads: 5 }),
    ).rejects.toThrow("Unauthorized");
  });

  it.each(["member", "accountant"])(
    "refuses the %s role everywhere",
    async (role) => {
      const { pkg, res } = await newShare();
      as(a, role);
      expect(
        refusal(
          await createShareLink({
            packageId: pkg.id,
            expiryDays: 7,
            maxDownloads: 5,
          }),
        ),
      ).toBe("forbidden");
      expect(refusal(await revokeShareLink(pkg.id))).toBe("forbidden");
      expect(
        refusal(
          await emailShareLink({
            packageId: pkg.id,
            token: res.token,
            recipient: "acc@example.test",
            confirmed: true,
          }),
        ),
      ).toBe("forbidden");
      expect(refusal(await getShareActivity(pkg.id))).toBe("forbidden");
      expect(sendEmailMock).not.toHaveBeenCalled();
    },
  );

  it("an admin can share", async () => {
    as(a, "admin");
    expect((await newShare()).res.token).toBeTruthy();
  });

  it("returns the link, the password and the flags, once", async () => {
    const { res } = await newShare();
    expect(res.link).toBe(
      `https://app.example.test/share/package/${res.token}`,
    );
    expect(res.password).toMatch(/^[A-Z2-9-]{19}$/);
    expect(res.emailAvailable).toBe(true);
    expect(res.privateHost).toBe(false);
  });

  it("rejects bad input without touching the database", async () => {
    for (const bad of [
      { packageId: "nope", expiryDays: 7, maxDownloads: 5 },
      { packageId: a.orgId, expiryDays: 3, maxDownloads: 5 },
      { packageId: a.orgId, expiryDays: 7, maxDownloads: 0 },
      { packageId: a.orgId, expiryDays: 7, maxDownloads: 21 },
    ]) {
      expect(refusal(await createShareLink(bad))).toBe("invalid");
    }
  });

  it("org B can not create, revoke, email or list org A's share", async () => {
    const { pkg, res } = await newShare();
    as(b);
    expect(
      refusal(
        await createShareLink({
          packageId: pkg.id,
          expiryDays: 7,
          maxDownloads: 5,
        }),
      ),
    ).toBe("notFound");
    expect(refusal(await revokeShareLink(pkg.id))).toBe("notFound");
    expect(
      refusal(
        await emailShareLink({
          packageId: pkg.id,
          token: res.token,
          recipient: "acc@example.test",
          confirmed: true,
        }),
      ),
    ).toBe("notFound");
    expect(await getShareActivity(pkg.id)).toEqual({
      ok: true,
      data: { events: [] },
    });
    // Control: the owning org sees the events of the same package.
    as(a);
    const own = await getShareActivity(pkg.id);
    expect(
      own.ok && own.data.events.map((e: { type: string }) => e.type),
    ).toContain("accountant_package.share_created");
    expect(sendEmailMock).not.toHaveBeenCalled();
    const [row] = await db
      .select()
      .from(accountantPackages)
      .where(eq(accountantPackages.id, pkg.id));
    expect(row.shareRevokedAt).toBeNull();
  });

  describe("emailShareLink", () => {
    // A fresh org per test: the per-org hourly limit would add up otherwise.
    beforeEach(async () => {
      as(await seedOrgWithUser(db, `act-mail-${++orgCount}`));
    });

    const send = (
      packageId: string,
      token: string,
      over: Record<string, unknown> = {},
    ) =>
      emailShareLink({
        packageId,
        token,
        recipient: "Acc@Example.test",
        confirmed: true,
        ...over,
      } as never);

    it("mails the link, lower-cased recipient, never the password", async () => {
      const { pkg, res } = await newShare();
      expect(await send(pkg.id, res.token)).toEqual({
        ok: true,
        data: expect.anything(),
      });
      const mail = sendEmailMock.mock.calls[0][0];
      expect(mail.to).toBe("acc@example.test");
      expect(mail.text).toContain(res.link);
      expect(JSON.stringify(mail)).not.toContain(res.password);
    });

    it("needs confirmed: true", async () => {
      const { pkg, res } = await newShare();
      expect(refusal(await send(pkg.id, res.token, { confirmed: false }))).toBe(
        "invalid",
      );
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it.each([
      "a@x.test, b@x.test",
      "a@x.test;b@x.test",
      "a@x.test\nBcc: b@x.test",
      "a@x.test b@x.test",
      "not-an-email",
      `${"a".repeat(250)}@x.test`,
    ])("rejects the recipient %j", async (recipient) => {
      const { pkg, res } = await newShare();
      expect(refusal(await send(pkg.id, res.token, { recipient }))).toBe(
        "invalid",
      );
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("does not send the link of another package", async () => {
      const one = await newShare();
      const two = await newShare();
      expect(refusal(await send(one.pkg.id, two.res.token))).toBe("notFound");
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("does not send a link after it is revoked", async () => {
      const { pkg, res } = await newShare();
      await revokeShareLink(pkg.id);
      expect((await send(pkg.id, res.token)).ok).toBe(false);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("keeps CR and LF out of the subject", async () => {
      as(a, "owner", "Acme\r\nBcc: evil@x.test");
      const { pkg, res } = await newShare();
      await send(pkg.id, res.token);
      expect(sendEmailMock.mock.calls[0][0].subject).not.toMatch(/[\r\n]/);
    });

    it("allows three emails per package, the fourth is refused", async () => {
      const { pkg, res } = await newShare();
      for (let i = 0; i < 3; i++) {
        expect((await send(pkg.id, res.token)).ok).toBe(true);
      }
      expect(refusal(await send(pkg.id, res.token))).toBe("packageLimit");
      expect(sendEmailMock).toHaveBeenCalledTimes(3);
    });

    it("allows ten emails per org per hour, the eleventh is refused", async () => {
      const org = await seedOrgWithUser(db, "act-limit");
      as(org);
      let refused: Parameters<typeof refusal>[0] | undefined;
      for (let i = 0; i < 4; i++) {
        const { pkg, res } = await newShare(org);
        for (let j = 0; j < 3 && i * 3 + j < 11; j++) {
          const r = await send(pkg.id, res.token);
          if (!r.ok) refused = r;
        }
      }
      expect(refusal(refused!)).toBe("orgLimit");
      expect(sendEmailMock).toHaveBeenCalledTimes(10);
    });

    it("counts only the last hour toward the org limit", async () => {
      const org = await seedOrgWithUser(db, "act-hour");
      as(org);
      for (let i = 0; i < 4; i++) {
        const { pkg, res } = await newShare(org);
        for (let j = 0; j < 3 && i * 3 + j < 10; j++) {
          expect((await send(pkg.id, res.token)).ok).toBe(true);
        }
      }
      const { pkg, res } = await newShare(org);
      expect(refusal(await send(pkg.id, res.token))).toBe("orgLimit");
      await db
        .update(activities)
        .set({ createdAt: sql`now() - interval '61 minutes'` })
        .where(eq(activities.orgId, org.orgId));
      expect((await send(pkg.id, res.token)).ok).toBe(true);
    });

    it("a new link does not reset the count of emails of the package", async () => {
      const { pkg, res } = await newShare();
      for (let i = 0; i < 3; i++) await send(pkg.id, res.token);
      expect((await send(pkg.id, res.token)).ok).toBe(false);
      const next = await createShareLink({
        packageId: pkg.id,
        expiryDays: 7,
        maxDownloads: 5,
      });
      if (!next.ok) throw new Error(next.error.code);
      expect(refusal(await send(pkg.id, next.data.token))).toBe("packageLimit");
    });

    it("gives the slot back when sending fails", async () => {
      const { pkg, res } = await newShare();
      sendEmailMock.mockRejectedValueOnce(new Error("smtp down"));
      expect(refusal(await send(pkg.id, res.token))).toBe("sendFailed");
      const rows = await db
        .select()
        .from(activities)
        .where(eq(activities.entityId, pkg.id));
      expect(rows.map((r) => r.type)).not.toContain(
        "accountant_package.share_emailed",
      );
      for (let i = 0; i < 3; i++) {
        expect((await send(pkg.id, res.token)).ok).toBe(true);
      }
    });

    it("reports email as unavailable when SMTP is not set up", async () => {
      const { pkg, res } = await newShare();
      emailConfigured.value = false;
      expect(refusal(await send(pkg.id, res.token))).toBe("emailUnavailable");
      const again = await createShareLink({
        packageId: pkg.id,
        expiryDays: 7,
        maxDownloads: 5,
      });
      expect(again.ok && again.data.emailAvailable).toBe(false);
    });
  });
});

describe("share limits in the entity schema", () => {
  it("match the limits of the share module", async () => {
    const lib = await import("@/lib/accountant-package");
    const { ACCOUNTANT_SHARE_LIMITS } = await import("@/lib/entities");
    expect(ACCOUNTANT_SHARE_LIMITS).toEqual({
      expiryDays: lib.SHARE_EXPIRY_DAYS,
      minDownloads: lib.MIN_DOWNLOADS,
      maxDownloads: lib.MAX_DOWNLOADS,
      defaultDownloads: lib.DEFAULT_DOWNLOADS,
    });
  });
});
