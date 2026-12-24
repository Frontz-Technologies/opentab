import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { generateObjectMock, isFeatureEnabledMock } = vi.hoisted(() => ({
  generateObjectMock: vi.fn(),
  isFeatureEnabledMock: vi.fn(),
}));

// Mirrors the AI SDK's NoObjectGeneratedError.isInstance shape so the
// production catch-block can branch on it. vi.hoisted lets the hoisted vi.mock
// factory capture it.
const { NoObjectGeneratedErrorStub } = vi.hoisted(() => {
  class NoObjectGeneratedErrorStub extends Error {
    text?: string;
    static isInstance(err: unknown): err is NoObjectGeneratedErrorStub {
      return err instanceof NoObjectGeneratedErrorStub;
    }
  }
  return { NoObjectGeneratedErrorStub };
});

vi.mock("ai", () => ({
  generateObject: generateObjectMock,
  NoObjectGeneratedError: NoObjectGeneratedErrorStub,
}));

const { logCalls } = vi.hoisted(() => ({ logCalls: [] as unknown[][] }));
vi.mock("@/lib/logging", () => ({
  currentTraceId: () => undefined,
  createLogger: () => ({
    info: (...args: unknown[]) => logCalls.push(["info", ...args]),
    warn: (...args: unknown[]) => logCalls.push(["warn", ...args]),
    error: (...args: unknown[]) => logCalls.push(["error", ...args]),
    debug: (...args: unknown[]) => logCalls.push(["debug", ...args]),
    time: () => () => {},
  }),
}));

vi.mock("@/lib/ai/features", () => ({
  isFeatureEnabled: isFeatureEnabledMock,
}));

vi.mock("@/lib/ai/provider", () => ({
  createAiProvider: vi.fn(() => ({ id: "mock-language-model" })),
}));

import { AiBudgetExceededError, AiConfigError } from "@/lib/ai-usage";
import {
  getAiColumnMatches,
  buildSamplesByHeader,
} from "@/lib/import/core/ai-match";

const INVOICES_FIELDS = [
  { name: "invoiceNumber", required: true },
  { name: "contactName", required: true },
  { name: "total", required: true },
  { name: "issueDate", required: false },
];

const USAGE = {
  orgId: "o",
  feature: "import_match",
  keySource: "org",
} as const;

const FIXED_INPUT = {
  usage: USAGE,
  apiKey: "sk-test",
  model: "openai/gpt-4o",
  entityKey: "invoices",
  fields: INVOICES_FIELDS,
  unmappedHeaders: ["#"],
  samplesByHeader: { "#": ["INV-1"] },
};

beforeEach(() => {
  logCalls.length = 0;
  generateObjectMock.mockReset();
  isFeatureEnabledMock.mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getAiColumnMatches", () => {
  it("returns [] when feature is disabled", async () => {
    isFeatureEnabledMock.mockReturnValue(false);
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out).toEqual([]);
    expect(generateObjectMock).not.toHaveBeenCalled();
  });

  it("returns [] when there are no unmapped headers", async () => {
    const out = await getAiColumnMatches({
      ...FIXED_INPUT,
      unmappedHeaders: [],
      samplesByHeader: {},
    });
    expect(out).toEqual([]);
    expect(generateObjectMock).not.toHaveBeenCalled();
  });

  it("forwards each unmapped header's pre-trimmed samples to generateObject", async () => {
    generateObjectMock.mockResolvedValue({ object: { matches: [] } });
    await getAiColumnMatches({
      ...FIXED_INPUT,
      unmappedHeaders: ["#", "Customer", "Amount"],
      samplesByHeader: {
        "#": ["INV-1", "INV-2", "INV-3"],
        Customer: ["A Corp", "B Corp", "C Corp"],
        Amount: ["1000", "2000", "3000"],
      },
    });
    expect(generateObjectMock).toHaveBeenCalledOnce();
    const arg = generateObjectMock.mock.calls[0][0];
    const prompt = JSON.parse(arg.prompt) as {
      theirColumns: { header: string; samples: string[] }[];
    };
    expect(prompt.theirColumns).toHaveLength(3);
    expect(prompt.theirColumns[0]).toEqual({
      header: "#",
      samples: ["INV-1", "INV-2", "INV-3"],
    });
  });

  it("sends a field's hint to the model and never auto-applies a confirm-only field", async () => {
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          { ourField: "invoiceNumber", theirHeader: "#", confidence: 0.95 },
          { ourField: "contactName", theirHeader: "Name", confidence: 0.95 },
        ],
      },
    });
    const out = await getAiColumnMatches({
      ...FIXED_INPUT,
      fields: [
        {
          name: "invoiceNumber",
          required: true,
          hint: "The supplier's own number",
          confirmOnly: true,
        },
        { name: "contactName", required: true },
      ],
      unmappedHeaders: ["#", "Name"],
      samplesByHeader: {},
    });
    const prompt = JSON.parse(generateObjectMock.mock.calls[0][0].prompt) as {
      ourFields: { name: string; hint?: string; confirmOnly?: boolean }[];
    };
    expect(prompt.ourFields[0].hint).toBe("The supplier's own number");
    expect(prompt.ourFields[0].confirmOnly).toBeUndefined();
    expect(out.find((m) => m.ourField === "invoiceNumber")).toMatchObject({
      confidence: 0.95,
      autoApply: false,
    });
    expect(out.find((m) => m.ourField === "contactName")?.autoApply).toBe(true);
  });

  it("filters out hallucinated ourField values", async () => {
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          { ourField: "fakeField", theirHeader: "#", confidence: 0.9 },
          { ourField: "invoiceNumber", theirHeader: "#", confidence: 0.9 },
        ],
      },
    });
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out).toHaveLength(1);
    expect(out[0].ourField).toBe("invoiceNumber");
  });

  it("filters out matches with theirHeader not in unmappedHeaders", async () => {
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          {
            ourField: "invoiceNumber",
            theirHeader: "Stranger",
            confidence: 0.9,
          },
        ],
      },
    });
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out).toEqual([]);
  });

  it("drops matches with confidence < 0.50", async () => {
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          { ourField: "invoiceNumber", theirHeader: "#", confidence: 0.3 },
        ],
      },
    });
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out).toEqual([]);
  });

  it("marks autoApply: true when confidence >= 0.85", async () => {
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          { ourField: "invoiceNumber", theirHeader: "#", confidence: 0.92 },
        ],
      },
    });
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out[0].autoApply).toBe(true);
  });

  it("marks autoApply: false when 0.50 <= confidence < 0.85", async () => {
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          { ourField: "invoiceNumber", theirHeader: "#", confidence: 0.65 },
        ],
      },
    });
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out[0].autoApply).toBe(false);
  });

  it("keeps a match whose reason is long and cuts the reason", async () => {
    const answer = {
      matches: [
        {
          ourField: "invoiceNumber",
          theirHeader: "#",
          confidence: 0.9,
          reason: "The samples look like invoice numbers. ".repeat(5),
        },
      ],
    };
    // As the AI SDK does: an answer that fails the schema is an error.
    generateObjectMock.mockImplementation(({ schema }) =>
      Promise.resolve({ object: schema.parse(answer) }),
    );
    const [match] = await getAiColumnMatches(FIXED_INPUT);
    expect(match).toMatchObject({ ourField: "invoiceNumber", autoApply: true });
    expect(match.reason).toBe(answer.matches[0].reason.slice(0, 80));
  });

  it("returns [] on LLM error and does not throw", async () => {
    generateObjectMock.mockRejectedValue(new Error("network down"));
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out).toEqual([]);
  });

  it("returns [] on schema-validation failure (NoObjectGeneratedError)", async () => {
    const err = new NoObjectGeneratedErrorStub("malformed JSON from model");
    err.text = "garbage that doesn't fit the schema";
    generateObjectMock.mockRejectedValue(err);
    const out = await getAiColumnMatches(FIXED_INPUT);
    expect(out).toEqual([]);
  });

  it("logs the error name, status and code of a failed match, never the provider's text", async () => {
    const secret = "provider said: sk-test and the customer's CSV row";
    const failure = Object.assign(new Error(secret), {
      name: "APICallError",
      statusCode: 429,
      code: "rate_limited",
      responseBody: secret,
    });
    generateObjectMock.mockRejectedValueOnce(failure);
    const noObject = new NoObjectGeneratedErrorStub(secret);
    noObject.text = secret;
    generateObjectMock.mockRejectedValueOnce(noObject);

    await getAiColumnMatches(FIXED_INPUT);
    await getAiColumnMatches(FIXED_INPUT);

    const logged = JSON.stringify(logCalls);
    expect(logged).not.toContain("provider said");
    expect(logged).not.toContain("sk-test");
    expect(logged).not.toContain("customer");
    expect(logCalls[0][2]).toMatchObject({
      errorName: "APICallError",
      status: 429,
      code: "rate_limited",
    });
    expect(logCalls).toHaveLength(2);
  });

  it("asks for a reason that is required but may be null, as strict structured output needs, and drops a null one", async () => {
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          {
            ourField: "invoiceNumber",
            theirHeader: "#",
            confidence: 0.9,
            reason: null,
          },
        ],
      },
    });

    const out = await getAiColumnMatches(FIXED_INPUT);

    const { schema } = generateObjectMock.mock.calls[0][0];
    const match = { ourField: "a", theirHeader: "b", confidence: 0.9 };
    expect(schema.safeParse({ matches: [match] }).success).toBe(false);
    expect(
      schema.safeParse({ matches: [{ ...match, reason: null }] }).success,
    ).toBe(true);
    expect(out[0].reason).toBeUndefined();
  });

  it("caps unmappedHeaders at 25 when more are submitted (large CSV resilience)", async () => {
    generateObjectMock.mockResolvedValue({ object: { matches: [] } });
    const fortyHeaders = Array.from({ length: 40 }, (_, i) => `col${i}`);
    const samples: Record<string, string[]> = {};
    for (const h of fortyHeaders) samples[h] = ["x"];
    await getAiColumnMatches({
      ...FIXED_INPUT,
      unmappedHeaders: fortyHeaders,
      samplesByHeader: samples,
    });
    const arg = generateObjectMock.mock.calls[0][0];
    const prompt = JSON.parse(arg.prompt) as {
      theirColumns: { header: string; samples: string[] }[];
    };
    expect(prompt.theirColumns).toHaveLength(25);
    // Order preserved: leftmost CSV columns are the ones we send.
    expect(prompt.theirColumns[0].header).toBe("col0");
    expect(prompt.theirColumns[24].header).toBe("col24");
  });

  it("filters out matches whose theirHeader was truncated past the cap", async () => {
    // The unmappedSet holds only the truncated subset, so a match for a header
    // we never sent is rejected.
    const fortyHeaders = Array.from({ length: 40 }, (_, i) => `col${i}`);
    const samples: Record<string, string[]> = {};
    for (const h of fortyHeaders) samples[h] = ["x"];
    generateObjectMock.mockResolvedValue({
      object: {
        matches: [
          { ourField: "invoiceNumber", theirHeader: "col0", confidence: 0.9 },
          // col30 was truncated out of the prompt, so this match must be dropped.
          { ourField: "invoiceNumber", theirHeader: "col30", confidence: 0.9 },
        ],
      },
    });
    const out = await getAiColumnMatches({
      ...FIXED_INPUT,
      unmappedHeaders: fortyHeaders,
      samplesByHeader: samples,
    });
    expect(out).toHaveLength(1);
    expect(out[0].theirHeader).toBe("col0");
  });
});

describe("buildSamplesByHeader", () => {
  it("returns up to 3 non-empty samples per header", () => {
    expect(
      buildSamplesByHeader(
        [
          { "#": "INV-1", Customer: "A Corp" },
          { "#": "INV-2", Customer: "B Corp" },
          { "#": "INV-3", Customer: "C Corp" },
          { "#": "INV-4", Customer: "D Corp" },
        ],
        ["#", "Customer"],
      ),
    ).toEqual({
      "#": ["INV-1", "INV-2", "INV-3"],
      Customer: ["A Corp", "B Corp", "C Corp"],
    });
  });

  it("truncates each sample to 32 chars", () => {
    const long = "x".repeat(60);
    const out = buildSamplesByHeader([{ Note: long }], ["Note"]);
    expect(out.Note[0]).toHaveLength(32);
  });

  it("skips empty + whitespace-only values", () => {
    expect(
      buildSamplesByHeader(
        [{ Number: "" }, { Number: "   " }, { Number: "INV-3" }],
        ["Number"],
      ),
    ).toEqual({ Number: ["INV-3"] });
  });

  it("returns an empty array for headers with no non-empty rows", () => {
    expect(
      buildSamplesByHeader([{ Empty: "" }, { Empty: "" }], ["Empty"]),
    ).toEqual({ Empty: [] });
  });

  it("scans at most 200 rows even on huge CSVs (avoids 50k-row walks)", () => {
    // A 50k-row CSV with values only on row 250 — we should NOT find them
    // because the scan caps at the first 200 rows.
    const rows: Record<string, string>[] = [];
    for (let i = 0; i < 50_000; i++)
      rows.push({ Sparse: i === 250 ? "X" : "" });
    expect(buildSamplesByHeader(rows, ["Sparse"])).toEqual({ Sparse: [] });

    // Sanity: a value at row 100 IS found (still inside the 200-row window).
    const rowsHit: Record<string, string>[] = [];
    for (let i = 0; i < 50_000; i++)
      rowsHit.push({ Sparse: i === 100 ? "Y" : "" });
    expect(buildSamplesByHeader(rowsHit, ["Sparse"])).toEqual({
      Sparse: ["Y"],
    });
  });
});

describe("getAiColumnMatches with an AI limit", () => {
  it.each([new AiBudgetExceededError(), new AiConfigError()])(
    "rethrows %s instead of returning no suggestions",
    async (error) => {
      generateObjectMock.mockRejectedValueOnce(error);
      await expect(getAiColumnMatches(FIXED_INPUT)).rejects.toBe(error);
    },
  );
});
