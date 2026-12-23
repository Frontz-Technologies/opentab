import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  creditNotes,
  countryIntegrationSubmissions,
  CREDIT_NOTE_STATUS,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";

const { dbHolder, getProviderMock, recordActivityMock, submitCnMock } =
  vi.hoisted(() => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getProviderMock: vi.fn(),
    recordActivityMock: vi.fn().mockResolvedValue(undefined),
    submitCnMock: vi.fn().mockResolvedValue({ ok: true, externalId: "X" }),
  }));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/country", () => ({
  getCountryProvider: getProviderMock,
}));

vi.mock("@/lib/activities/record", () => ({
  recordActivity: recordActivityMock,
}));

import { submitCreditNoteThroughPlugins } from "../lib/country/submit-credit-note";

describe("submitCreditNoteThroughPlugins: direct submission switch", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let creditNoteId: string;

  function stubProvider() {
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "Stub",
          requiresCredentials: false,
          submitCreditNote: submitCnMock,
        },
      ],
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Test Org",
        slug: "test-org-cn-switch",
        countryCode: "GR",
      })
      .returning();
    orgId = org.id;

    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Test Client" })
      .returning();

    const [cn] = await ctx.db
      .insert(creditNotes)
      .values({
        orgId,
        contactId: contact.id,
        creditNoteNumber: "CN-0001",
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Test Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    creditNoteId = cn.id;
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    submitCnMock.mockClear();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses and writes no row when the switch is off", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    stubProvider();

    const results = await submitCreditNoteThroughPlugins(
      creditNoteId,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );

    expect(results).toHaveLength(1);
    expect(results[0].kind).toBe("unknown");
    expect(results[0].ok).toBe(false);
    expect(results[0].errorCode).toBe("DIRECT_SUBMISSION_DISABLED");
    expect(submitCnMock).not.toHaveBeenCalled();

    const rows = await dbHolder.current
      .select()
      .from(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.orgId, orgId));
    expect(rows).toHaveLength(0);
  });

  it("returns [] for a provider without integrations when the switch is off", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    getProviderMock.mockReturnValue({ code: "GR", integrations: [] });

    const results = await submitCreditNoteThroughPlugins(
      creditNoteId,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );

    expect(results).toEqual([]);
  });

  it("submits when the variable is on", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    stubProvider();

    const results = await submitCreditNoteThroughPlugins(
      creditNoteId,
      { id: orgId, taxId: "123456789", countryCode: "GR" },
      null,
    );

    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);
    expect(submitCnMock).toHaveBeenCalledTimes(1);

    const rows = await dbHolder.current
      .select()
      .from(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.orgId, orgId));
    expect(rows).toHaveLength(1);
  });
});
