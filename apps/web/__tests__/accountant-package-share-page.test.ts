import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import { createTestDb } from "@opentab/db/test-utils";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";
import { seedReadyPackage } from "./helpers/share-fixture";

const { dbHolder, cookieJar } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  cookieJar: { value: undefined as string | undefined },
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
  headers: async () => new Headers({ "accept-language": "en" }),
  cookies: async () => ({
    get: (name: string) =>
      name === "ap_share" && cookieJar.value !== undefined
        ? { name, value: cookieJar.value }
        : undefined,
  }),
}));

import {
  createShare,
  hashShareToken,
  revokeShare,
  signShareCookie,
} from "@/lib/accountant-package";
import SharePage from "@/app/share/package/[token]/page";

describe("share page", () => {
  let teardown: () => Promise<void>;
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let packageId: string;
  let token: string;

  beforeAll(async () => {
    process.env.BETTER_AUTH_SECRET = "page-test-secret-page-test-secret-1";
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(ctx.db, "page");
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(async () => {
    const pkg = await seedReadyPackage(dbHolder.current, org);
    packageId = pkg.id;
    const share = (await createShare(
      {
        orgId: org.orgId,
        userId: org.userId,
        packageId,
        expiryDays: 7,
        maxDownloads: 5,
      },
      dbHolder.current,
    ))!;
    token = share.token;
    cookieJar.value = signShareCookie({
      tokenHash: hashShareToken(token),
      ttlMs: 60_000,
    });
  });

  async function companyName() {
    const [row] = await dbHolder.current
      .select({ name: organisations.name })
      .from(organisations)
      .where(eq(organisations.id, org.orgId));
    return row.name;
  }

  async function render(query: Record<string, string> = {}) {
    const element = await SharePage({
      params: Promise.resolve({ token }),
      searchParams: Promise.resolve(query),
    });
    return renderToStaticMarkup(element);
  }

  it("shows the document details and Download with a valid cookie", async () => {
    const html = await render();
    expect(html).toContain('data-testid="share-download"');
    expect(html).not.toContain('data-testid="share-gone"');
    expect(html).toContain(await companyName());
    expect(html).toContain("2026-03");
    expect(html).toContain("1.2 KB");
  });

  it("shows only the form without a cookie", async () => {
    cookieJar.value = undefined;
    const html = await render();
    expect(html).not.toContain(await companyName());
    expect(html).not.toContain("2026-03");
    expect(html).not.toContain('data-testid="share-download"');
    expect(html).not.toContain('data-testid="share-gone"');
  });

  it("shows the no-longer-available text and no data after a revoke", async () => {
    await revokeShare(
      { orgId: org.orgId, userId: org.userId, packageId },
      dbHolder.current,
    );
    const html = await render();
    expect(html).toContain('data-testid="share-gone"');
    expect(html).not.toContain(await companyName());
    expect(html).not.toContain("2026-03");
    expect(html).not.toContain('data-testid="share-download"');
  });

  it("shows the no-longer-available text for ?gone=1 without a cookie", async () => {
    cookieJar.value = undefined;
    const html = await render({ gone: "1" });
    expect(html).toContain('data-testid="share-gone"');
    expect(html).not.toContain('data-testid="share-download"');
  });

  it("marks a wrong password as an error", async () => {
    cookieJar.value = undefined;
    const html = await render({ error: "1" });
    expect(html).toContain("text-error");
  });
});
