import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  organisations,
  countryIntegrationCredentials,
} from "@opentab/db/schema";
import { enabledIntegrations } from "@/lib/country/enablement";

type Ctx = Awaited<ReturnType<typeof createTestDb>>;

describe("enabledIntegrations", () => {
  let ctx: Ctx;

  beforeAll(async () => {
    ctx = await createTestDb();
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  async function makeOrg(slug: string, countryCode: string) {
    const [org] = await ctx.db
      .insert(organisations)
      .values(testOrg({ name: slug, slug, countryCode }))
      .returning();
    return org;
  }

  async function addCredential(
    orgId: string,
    opts: { countryCode: string; kind: string; isActive: boolean },
  ) {
    await ctx.db.insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: opts.countryCode,
      kind: opts.kind,
      configJson: {},
      isActive: opts.isActive,
    });
  }

  async function kindsOf(org: { id: string; countryCode: string }) {
    const result = await enabledIntegrations(ctx.db, {
      id: org.id,
      countryCode: org.countryCode,
    });
    return result.map((i) => i.kind);
  }

  it("is empty for a GR org with no credential row", async () => {
    const org = await makeOrg("enablement-no-credential", "GR");
    expect(await kindsOf(org)).toEqual([]);
  });

  it("lists mydata for a GR org with an active credential", async () => {
    const org = await makeOrg("enablement-active", "GR");
    await addCredential(org.id, {
      countryCode: "GR",
      kind: "mydata",
      isActive: true,
    });
    expect(await kindsOf(org)).toEqual(["mydata"]);
  });

  it("is empty when the credential is inactive", async () => {
    const org = await makeOrg("enablement-inactive", "GR");
    await addCredential(org.id, {
      countryCode: "GR",
      kind: "mydata",
      isActive: false,
    });
    expect(await kindsOf(org)).toEqual([]);
  });

  it("does not see another org's credential", async () => {
    const org = await makeOrg("enablement-no-own", "GR");
    const other = await makeOrg("enablement-other-owner", "GR");
    await addCredential(other.id, {
      countryCode: "GR",
      kind: "mydata",
      isActive: true,
    });
    expect(await kindsOf(org)).toEqual([]);
  });

  it("is empty when the credential belongs to another country", async () => {
    const org = await makeOrg("enablement-de-credential", "GR");
    await addCredential(org.id, {
      countryCode: "DE",
      kind: "mydata",
      isActive: true,
    });
    expect(await kindsOf(org)).toEqual([]);
  });

  it("is empty for a kind the provider does not declare", async () => {
    const org = await makeOrg("enablement-unknown-kind", "GR");
    await addCredential(org.id, {
      countryCode: "GR",
      kind: "other",
      isActive: true,
    });
    expect(await kindsOf(org)).toEqual([]);
  });

  it("answers per org", async () => {
    const orgA = await makeOrg("enablement-scoped-a", "GR");
    const orgB = await makeOrg("enablement-scoped-b", "GR");
    for (const o of [orgA, orgB]) {
      await addCredential(o.id, {
        countryCode: "GR",
        kind: "mydata",
        isActive: true,
      });
    }
    expect(await kindsOf(orgA)).toEqual(["mydata"]);
    expect(await kindsOf(orgB)).toEqual(["mydata"]);

    await ctx.db
      .delete(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, orgB.id));

    expect(await kindsOf(orgA)).toEqual(["mydata"]);
    expect(await kindsOf(orgB)).toEqual([]);
  });
});
