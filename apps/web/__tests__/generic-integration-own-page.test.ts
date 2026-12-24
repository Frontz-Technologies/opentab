import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createTestDb } from "@opentab/db/test-utils";
import { countryIntegrationCredentials } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

// The generic settings actions serve only integrations without their own
// settings page.

const { dbHolder, m, withPage, plain } = vi.hoisted(() => {
  const make = (kind: string, settingsPage?: object) => ({
    kind,
    label: kind,
    settingsPage,
    configSchema: undefined as unknown,
    validateCredentials: vi.fn(),
    onCredentialsSaved: vi.fn(),
    onCredentialsRemoved: vi.fn(),
  });
  return {
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    m: { getSession: vi.fn() },
    withPage: make("stub", { slug: "stub-page", component: "./x" }),
    plain: make("plain"),
  };
});
withPage.configSchema = plain.configSchema = z.object({ token: z.string() });

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/country", async (orig) => ({
  ...(await orig<object>()),
  getCountryProvider: () => ({ code: "GR", integrations: [withPage, plain] }),
}));

process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("hex");
const actions =
  await import("../app/(app)/settings/integrations/[slug]/actions");

function form() {
  const f = new FormData();
  f.set("token", "fictional-token");
  return f;
}

describe("generic integration actions", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    orgId = await seedOrg(dbHolder.current, `generic-own-page-${++n}`);
    m.getSession.mockResolvedValue({
      user: { id: "u1" },
      role: "owner",
      org: { id: orgId, countryCode: "GR" },
    });
    for (const i of [withPage, plain]) {
      i.validateCredentials.mockReset();
      i.onCredentialsSaved.mockReset();
      i.onCredentialsRemoved.mockReset();
    }
  });

  const rows = () =>
    dbHolder.current
      .select()
      .from(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, orgId));

  for (const slug of ["stub", "stub-page"]) {
    it(`refuses save, test and delete for "${slug}" and changes nothing`, async () => {
      await dbHolder.current.insert(countryIntegrationCredentials).values({
        orgId,
        countryCode: "GR",
        kind: "stub",
        configJson: { token: "x" },
      });
      const refused = {
        ok: false,
        error: { code: "not_found", message: "Integration not found" },
      };
      expect(await actions.saveIntegrationCredentials(slug, form())).toEqual(
        refused,
      );
      expect(await actions.testIntegrationConnection(slug)).toEqual(refused);
      expect(await actions.deleteIntegrationCredentials(slug)).toEqual(refused);
      const left = await rows();
      expect(left).toHaveLength(1);
      expect(left[0].configJson).toEqual({ token: "x" });
      expect(withPage.validateCredentials).not.toHaveBeenCalled();
      expect(withPage.onCredentialsSaved).not.toHaveBeenCalled();
      expect(withPage.onCredentialsRemoved).not.toHaveBeenCalled();
    });
  }

  it("still saves and deletes an integration without its own page", async () => {
    expect(
      await actions.saveIntegrationCredentials("plain", form()),
    ).toMatchObject({ ok: true });
    expect((await rows()).map((r) => r.kind)).toEqual(["plain"]);
    expect(plain.onCredentialsSaved).toHaveBeenCalledWith(orgId);
    expect(await actions.deleteIntegrationCredentials("plain")).toMatchObject({
      ok: true,
    });
    expect(await rows()).toHaveLength(0);
    expect(plain.onCredentialsRemoved).toHaveBeenCalledWith(orgId);
  });

  describe("the shared demo account", () => {
    it("cannot store credentials: no row, nothing validated or started", async () => {
      m.getSession.mockResolvedValue({
        user: { id: "u1", isDemo: true },
        role: "owner",
        org: { id: orgId, countryCode: "GR" },
      });
      expect(await actions.saveIntegrationCredentials("plain", form())).toEqual(
        { success: false, error: "demo_limit" },
      );
      expect(await rows()).toHaveLength(0);
      expect(plain.validateCredentials).not.toHaveBeenCalled();
      expect(plain.onCredentialsSaved).not.toHaveBeenCalled();
    });

    it("an owner of another organisation gets past", async () => {
      expect(
        await actions.saveIntegrationCredentials("plain", form()),
      ).toMatchObject({ success: true });
      expect(await rows()).toHaveLength(1);
    });
  });
});
