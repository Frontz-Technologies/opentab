import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { Readable } from "stream";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { accountantPackages, activities } from "@opentab/db/schema";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";
import {
  DB_UTC_NOW,
  seedReadyPackage,
  setShareColumns,
} from "./helpers/share-fixture";

const { dbHolder, cookieJar, getFileStreamMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  cookieJar: { value: undefined as string | undefined },
  getFileStreamMock: vi.fn(),
}));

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
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "ap_share" && cookieJar.value !== undefined
        ? { name, value: cookieJar.value }
        : undefined,
  }),
}));
vi.mock("@/lib/storage", () => ({ getFileStream: getFileStreamMock }));

import {
  createShare,
  hashShareToken,
  revokeShare,
  signShareCookie,
} from "@/lib/accountant-package";
import { POST as unlock } from "@/app/share/package/[token]/unlock/route";
import {
  GET as download,
  HEAD as head,
} from "@/app/share/package/[token]/download/route";

describe("share routes", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let packageId: string;
  let token: string;
  let password: string;

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "route-test-secret-route-test-secret";
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(db, "routes");
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(async () => {
    cookieJar.value = undefined;
    getFileStreamMock.mockReset();
    getFileStreamMock.mockImplementation(async () =>
      Readable.from([Buffer.from("zipbytes")]),
    );
    const pkg = await seedReadyPackage(db, org);
    packageId = pkg.id;
    const share = (await createShare(
      {
        orgId: org.orgId,
        userId: org.userId,
        packageId,
        expiryDays: 7,
        maxDownloads: 5,
      },
      db,
    ))!;
    token = share.token;
    password = share.password;
  });

  const ctx = (t: string) => ({ params: Promise.resolve({ token: t }) });
  const post = (t: string, pw: string) =>
    unlock(
      new Request(`https://app.example.test/share/package/${t}/unlock`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ password: pw }).toString(),
      }),
      ctx(t),
    );
  const get = (t: string, headers: Record<string, string> = {}) =>
    download(
      new Request(`https://app.example.test/share/package/${t}/download`, {
        headers,
      }),
      ctx(t),
    );
  const validCookie = (t = token) =>
    signShareCookie({ tokenHash: hashShareToken(t), ttlMs: 300_000 });
  const count = async () =>
    (
      await db
        .select()
        .from(accountantPackages)
        .where(eq(accountantPackages.id, packageId))
    )[0].shareAccessCount;

  describe("unlock", () => {
    it("sets a locked-down cookie scoped to the link on the right password", async () => {
      const res = await post(token, password);
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`/share/package/${token}`);
      const cookie = res.headers.get("set-cookie")!;
      expect(cookie).toMatch(/^ap_share=/);
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Max-Age=300");
      expect(cookie).toContain(`Path=/share/package/${token}`);
      expect(cookie).toContain("Secure");
      expect(cookie).not.toContain(password);
    });

    it("unknown, wrong and locked links answer the same", async () => {
      const unknown = "Z".repeat(43);
      const answer = async (res: Response, t: string) => ({
        status: res.status,
        location: res.headers.get("location")!.replace(t, "[token]"),
        cookie: res.headers.get("set-cookie"),
        body: await res.text(),
      });
      const unknownRes = await answer(await post(unknown, "x"), unknown);
      const wrongRes = await answer(await post(token, "wrong"), token);
      for (let i = 0; i < 5; i++) await post(token, "wrong");
      const lockedRes = await answer(await post(token, password), token);

      expect(unknownRes).toEqual({
        status: 303,
        location: "/share/package/[token]?error=1",
        cookie: null,
        body: "",
      });
      expect(wrongRes).toEqual(unknownRes);
      expect(lockedRes).toEqual(unknownRes);
    });

    it("a right password on an expired link leads to the gone text, no cookie", async () => {
      await setShareColumns(db, packageId, {
        share_expires_at: `${DB_UTC_NOW} - interval '1 minute'`,
      });
      const res = await post(token, password);
      expect(res.headers.get("location")).toBe(
        `/share/package/${token}?gone=1`,
      );
      expect(res.headers.get("set-cookie")).toBeNull();
    });

    it("treats a missing, oversize or non-form body as a failed attempt", async () => {
      const bad = [
        new Request("https://x.test/u", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password }),
        }),
        new Request("https://x.test/u", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `password=${"a".repeat(10_000)}`,
        }),
        new Request("https://x.test/u", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "",
        }),
      ];
      for (const req of bad) {
        const res = await unlock(req, ctx(token));
        expect(res.headers.get("location")).toBe(
          `/share/package/${token}?error=1`,
        );
        expect(res.headers.get("set-cookie")).toBeNull();
      }
    });

    it("stops reading a chunked body with no length after the cap", async () => {
      let pulled = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          if (pulled > 1000) return controller.close();
          controller.enqueue(new TextEncoder().encode("a".repeat(1024)));
        },
      });
      const res = await unlock(
        new Request("https://x.test/u", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
          duplex: "half",
        } as RequestInit),
        ctx(token),
      );
      expect(res.headers.get("location")).toBe(
        `/share/package/${token}?error=1`,
      );
      expect(pulled).toBeLessThan(10);
    });

    it("accepts the password typed in lower case", async () => {
      const res = await post(token, ` ${password.toLowerCase()} `);
      expect(res.headers.get("set-cookie")).toMatch(/^ap_share=/);
    });

    it("answers 404 for a malformed token", async () => {
      expect((await post("short", "x")).status).toBe(404);
    });
  });

  describe("download", () => {
    it("streams the ZIP for a valid cookie and counts one download", async () => {
      cookieJar.value = validCookie();
      const res = await get(token);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/zip");
      expect(res.headers.get("content-disposition")).toBe(
        'attachment; filename="opentab-2026-03.zip"',
      );
      expect(await res.text()).toBe("zipbytes");
      expect(await count()).toBe(1);
      const events = await db
        .select()
        .from(activities)
        .where(eq(activities.entityId, packageId));
      expect(events.map((e) => e.type)).toContain(
        "accountant_package.share_downloaded",
      );
    });

    it.each([
      ["no cookie", () => undefined],
      ["junk", () => "abc"],
      ["another link's cookie", () => validCookie("Q".repeat(43))],
      [
        "an expired cookie",
        () =>
          signShareCookie(
            { tokenHash: hashShareToken(token), ttlMs: 1 },
            Date.now() - 10_000,
          ),
      ],
      [
        "a tampered cookie",
        () => `${validCookie().split(".")[0]}.${"x".repeat(43)}`,
      ],
    ])("answers 401 as HTML with %s, and counts nothing", async (_n, make) => {
      cookieJar.value = make();
      const res = await get(token, { "accept-language": "el" });
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toContain("text/html");
      const body = await res.text();
      expect(body).toContain(`href="/share/package/${token}"`);
      expect(body).toContain('lang="el"');
      expect(await count()).toBe(0);
      expect(getFileStreamMock).not.toHaveBeenCalled();
    });

    it("an old cookie stops after Regenerate, on the old and the new link", async () => {
      cookieJar.value = validCookie();
      const next = (await createShare(
        {
          orgId: org.orgId,
          userId: org.userId,
          packageId,
          expiryDays: 7,
          maxDownloads: 5,
        },
        db,
      ))!;
      // The old link is gone for good.
      expect((await get(token)).status).toBe(410);
      // The old cookie does not open the new link.
      expect((await get(next.token)).status).toBe(401);
      expect(await count()).toBe(0);
    });

    it("answers 410 at once after revoke, for a cookie holder", async () => {
      cookieJar.value = validCookie();
      expect((await get(token)).status).toBe(200);
      await revokeShare(
        { orgId: org.orgId, userId: org.userId, packageId },
        db,
      );
      const res = await get(token);
      expect(res.status).toBe(410);
      expect(res.headers.get("content-type")).toContain("text/html");
    });

    it("two parallel requests at the last allowed download give one 200", async () => {
      await setShareColumns(db, packageId, { share_access_count: "4" });
      cookieJar.value = validCookie();
      const statuses = (await Promise.all([get(token), get(token)])).map(
        (r) => r.status,
      );
      expect(statuses.sort()).toEqual([200, 410]);
    });

    it("HEAD does not use up a download", async () => {
      cookieJar.value = validCookie();
      const res = await head(
        new Request("https://x.test/d", { method: "HEAD" }),
        ctx(token),
      );
      expect(res.status).toBe(200);
      expect(await count()).toBe(0);
    });

    it("HEAD answers 410 like GET after revoke, 401 without a cookie", async () => {
      const headReq = () =>
        head(new Request("https://x.test/d", { method: "HEAD" }), ctx(token));
      expect((await headReq()).status).toBe(401);
      cookieJar.value = validCookie();
      await revokeShare(
        { orgId: org.orgId, userId: org.userId, packageId },
        db,
      );
      expect((await headReq()).status).toBe(410);
      expect((await get(token)).status).toBe(410);
      expect(await count()).toBe(0);
    });

    it("gives the download back when the stored file can not be read", async () => {
      cookieJar.value = validCookie();
      getFileStreamMock.mockRejectedValue(new Error("disk gone"));
      const res = await get(token);
      expect(res.status).toBe(500);
      expect(await res.text()).toBe("");
      expect(await count()).toBe(0);
    });

    it("answers 404 for a malformed token", async () => {
      expect((await get("nope")).status).toBe(404);
    });
  });
});
