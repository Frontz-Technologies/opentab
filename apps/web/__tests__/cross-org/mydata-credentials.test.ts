import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  organisations,
  countryIntegrationCredentials,
} from "@opentab/db/schema";

// loadMydataConfig(db, orgId) must only ever return the decrypted config of that
// organisation's own active myDATA row.

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("hex");

const { encryptField } = await import("../../lib/security/crypto");
const { loadMydataConfig } =
  await import("../../lib/country/providers/gr/integrations/mydata/inbound/credentials");
const { MydataInboundError } = await import("@opentab/country-gr/mydata");

const KEY_A = "fictional-key-org-a";
const KEY_B = "fictional-key-org-b";

describe("loadMydataConfig — cross-org", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  let orgNoRow: string;
  let orgInactive: string;
  let orgBadUser: string;
  let orgOtherCountry: string;

  async function addOrg(slug: string, countryCode: string) {
    const [o] = await dbHolder.current
      .insert(organisations)
      .values(testOrg({ name: slug, slug, countryCode }))
      .returning();
    return o.id;
  }

  async function addCred(
    orgId: string,
    config: Record<string, unknown>,
    opts: { isActive?: boolean; countryCode?: string } = {},
  ) {
    await dbHolder.current.insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: opts.countryCode ?? "GR",
      kind: "mydata",
      configJson: config,
      isActive: opts.isActive ?? true,
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    orgA = await addOrg("org-a-mydata-426", "GR");
    orgB = await addOrg("org-b-mydata-426", "GR");
    orgNoRow = await addOrg("org-none-mydata-426", "GR");
    orgInactive = await addOrg("org-inactive-mydata-426", "GR");
    orgBadUser = await addOrg("org-baduser-mydata-426", "GR");
    orgOtherCountry = await addOrg("org-de-mydata-426", "DE");

    await addCred(orgA, {
      aadeUserId: "user-a",
      subscriptionKey: encryptField(KEY_A),
      environment: "sandbox",
    });
    await addCred(orgB, {
      aadeUserId: "user-b",
      subscriptionKey: encryptField(KEY_B),
      environment: "production",
    });
    await addCred(
      orgInactive,
      {
        aadeUserId: "user-i",
        subscriptionKey: encryptField("fictional-key-inactive"),
        environment: "sandbox",
      },
      { isActive: false },
    );
    await addCred(orgBadUser, {
      aadeUserId: "user\nX-Evil: 1",
      subscriptionKey: encryptField("fictional-key-bad"),
      environment: "sandbox",
    });
    // Row stored under a country other than the organisation's own.
    await addCred(
      orgOtherCountry,
      {
        aadeUserId: "user-gr",
        subscriptionKey: encryptField("fictional-key-gr"),
        environment: "sandbox",
      },
      { countryCode: "GR" },
    );
  });

  afterAll(async () => {
    await teardown();
  });

  async function codeOf(orgId: string) {
    const failed = await loadMydataConfig(dbHolder.current, orgId).then(
      () => null,
      (e: unknown) => e,
    );
    if (!failed) return "ok";
    expect(failed).toBeInstanceOf(MydataInboundError);
    return (failed as InstanceType<typeof MydataInboundError>).code;
  }

  it("returns each organisation's own decrypted config", async () => {
    expect(await loadMydataConfig(dbHolder.current, orgA)).toEqual({
      aadeUserId: "user-a",
      subscriptionKey: KEY_A,
      environment: "sandbox",
    });
    expect(await loadMydataConfig(dbHolder.current, orgB)).toEqual({
      aadeUserId: "user-b",
      subscriptionKey: KEY_B,
      environment: "production",
    });
  });

  it("gives no_credentials for no row, an inactive row and an unknown org", async () => {
    expect(await codeOf(orgNoRow)).toBe("no_credentials");
    expect(await codeOf(orgInactive)).toBe("no_credentials");
    expect(await codeOf("00000000-0000-4000-8000-000000000000")).toBe(
      "no_credentials",
    );
  });

  it("gives no_credentials for a non-UUID id, with no database text", async () => {
    for (const id of ["not-a-uuid", "", "1; DROP TABLE x", "x".repeat(500)]) {
      expect(await codeOf(id)).toBe("no_credentials");
    }
  });

  it("does not return another organisation's row for the organisation's country", async () => {
    expect(await codeOf(orgOtherCountry)).toBe("no_credentials");
  });

  it("refuses a user id with a newline", async () => {
    expect(await codeOf(orgBadUser)).toBe("no_credentials");
  });

  it("refuses a user id that is not printable ASCII", async () => {
    const [row] = await dbHolder.current
      .select()
      .from(countryIntegrationCredentials)
      .where(eq(countryIntegrationCredentials.orgId, orgBadUser));
    await dbHolder.current
      .update(countryIntegrationCredentials)
      .set({
        configJson: {
          ...(row.configJson as Record<string, unknown>),
          aadeUserId: "χρήστης",
        },
      })
      .where(eq(countryIntegrationCredentials.id, row.id));
    expect(await codeOf(orgBadUser)).toBe("no_credentials");
  });

  it("keeps the key out of errors when decryption fails", async () => {
    const org = await addOrg("org-garbled-mydata-426", "GR");
    await addCred(org, {
      aadeUserId: "user-g",
      subscriptionKey: "not-a-valid-ciphertext",
      environment: "sandbox",
    });
    let message = "";
    try {
      await loadMydataConfig(dbHolder.current, org);
    } catch (err) {
      message = `${String(err)}${JSON.stringify(err)}${(err as Error).stack}`;
    }
    expect(message).toContain("no_credentials");
    expect(message).not.toContain("not-a-valid-ciphertext");
  });
});
