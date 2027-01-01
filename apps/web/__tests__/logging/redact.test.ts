import { describe, it, expect } from "vitest";
import { redactRemote } from "@/lib/logging";
import { SCHEDULES } from "@/lib/jobs/schedules";
import { defaultEvent, redactLocal, REMOTE_KEYS } from "@/lib/logging/redact";

describe("redactRemote", () => {
  it("keeps fixed fields", () => {
    const fields = {
      module: "invoices",
      event: "invoices.sent",
      traceId: "a".repeat(32),
      orgId: "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
      errorCode: "mail.failed",
    };
    expect(redactRemote("m", fields).attributes).toEqual(fields);
  });

  it("drops an unknown key and lists its name only", () => {
    const result = redactRemote("m", { userEmail: "x@y.com", count: 2 });
    expect(result.attributes).toEqual({ count: 2, droppedKeys: "userEmail" });
    expect(JSON.stringify(result)).not.toContain("x@y.com");
  });

  it("drops objects, arrays, null and Errors on allowed keys", () => {
    const result = redactRemote("m", {
      error: new Error("boom"),
      reason: ["a"],
      kind: { a: 1 },
      model: null,
    });
    expect(result.attributes).toEqual({
      droppedKeys: "error,reason,kind,model",
    });
  });

  it("skips undefined values without listing them", () => {
    const result = redactRemote("m", { traceId: undefined, count: 1 });
    expect(result.attributes).toEqual({ count: 1 });
  });

  it("drops all-digit id values and keeps uuids", () => {
    expect(redactRemote("m", { orgId: "123456789" }).attributes).toEqual({
      droppedKeys: "orgId",
    });
    const id = "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab";
    expect(redactRemote("m", { orgId: id }).attributes).toEqual({ orgId: id });
  });

  it("drops token-shaped id values and keeps uuids and trace ids", () => {
    const fake = "tok_CNRYabcdef0123456789abcdef012345";
    const uuid = "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab";
    const trace = "0af7651916cd43dd8448eb211c80319c";
    for (const key of ["invoiceId", "contactId"]) {
      expect(redactRemote("m", { [key]: fake }).attributes).toEqual({
        droppedKeys: key,
      });
      expect(redactRemote("m", { [key]: uuid }).attributes).toEqual({
        [key]: uuid,
      });
    }
    expect(redactRemote("m", { traceId: trace }).attributes).toEqual({
      traceId: trace,
    });
    expect(redactRemote("m", { traceId: fake }).attributes).toEqual({
      droppedKeys: "traceId",
    });
  });

  it("drops token keys with spaced or email-like values", () => {
    for (const value of ["a b", "x@y.com"]) {
      expect(redactRemote("m", { kind: value }).attributes).toEqual({
        droppedKeys: "kind",
      });
    }
  });

  it("scrubs text keys and the message", () => {
    const result = redactRemote("fail for bob@example.com", {
      error: "EAUTH for bob@example.com",
    });
    expect(result.message).toBe("fail for [email]");
    expect(result.attributes.error).toBe("EAUTH for [email]");
  });

  it("does not copy __proto__ or constructor", () => {
    const data = JSON.parse('{"__proto__":{"x":1},"constructor":"c"}');
    const keys = Object.keys(redactRemote("m", data).attributes);
    expect(keys).not.toContain("__proto__");
    expect(keys).not.toContain("constructor");
  });

  it("lists at most 10 dropped names", () => {
    const data: Record<string, unknown> = {};
    for (let i = 1; i <= 15; i++) data[`k${i}`] = "v";
    const names = String(redactRemote("m", data).attributes.droppedKeys);
    expect(names.split(",")).toHaveLength(10);
  });

  it("does not list key names that carry data", () => {
    const result = redactRemote("m", { "a@b.com": "v", k123456789: "v" });
    expect(result.attributes.droppedKeys).toBeUndefined();
  });

  it("has exact key names, and every *Id key is an id", () => {
    for (const [key, kind] of Object.entries(REMOTE_KEYS)) {
      expect(key).not.toMatch(/[*?]/);
      if (key.endsWith("Id") && key !== "jobId" && key !== "traceId")
        expect(kind).toBe("id");
    }
  });
});

describe("redactLocal", () => {
  it("redacts deny-listed keys at any depth, including nested arrays", () => {
    const data = { items: [{ password: "p" }, [{ apiKey: "k" }]], note: "ok" };
    expect(redactLocal(data)).toEqual({
      items: [{ password: "[REDACTED]" }, [{ apiKey: "[REDACTED]" }]],
      note: "ok",
    });
  });

  it("redacts the error file of an import, which holds row data", () => {
    const row = "name,tax id\nAcme,n/a";
    expect(redactLocal({ result: { errorCsv: row } })).toEqual({
      result: { errorCsv: "[REDACTED]" },
    });
    expect(JSON.stringify(redactLocal({ errorCsv: row }))).not.toContain(
      "Acme",
    );
  });

  it("redacts case-insensitively", () => {
    expect(redactLocal({ Token: "t" })).toEqual({ Token: "[REDACTED]" });
  });
});

describe("event field", () => {
  it("keeps a long hyphenated event name", () => {
    const attributes = redactRemote("m", {
      event: "billing.read-file-for-email-at-file",
    }).attributes;
    expect(attributes.event).toBe("billing.read-file-for-email-at-file");
    expect(attributes.droppedKeys).toBeUndefined();
  });

  it("keeps a short dotted event name", () => {
    const attributes = redactRemote("m", { event: "billing.sent" }).attributes;
    expect(attributes.event).toBe("billing.sent");
  });

  it.each([
    "Has Spaces",
    "billing.123456789012",
    "a".repeat(30),
    "billing/../x",
  ])("drops the malformed event name %j", (event) => {
    const attributes = redactRemote("m", { event }).attributes;
    expect(attributes.event).toBeUndefined();
    expect(String(attributes.droppedKeys).split(",")).toContain("event");
  });
});

describe("code identifier fields", () => {
  const MODULES = [
    "accountant-package-download",
    "accountant-share-actions",
    "country-integration-credentials",
    "credit-note-activity-csv",
    "job:build-accountant-package",
    "job:cleanup-temp-files",
    "job:mydata-sync",
    "job:process-source-record",
    "import:ai-match",
    "import:runner",
    "mydata-find-sent",
    "net-safety",
    "tool-catalogue",
    "dashboard-widgets",
    "worker",
    "invoice-pdf-route",
  ];

  it.each(MODULES)("keeps module %s", (name) => {
    const { attributes } = redactRemote("m", { module: name });
    expect(attributes.module).toBe(name);
  });

  it.each(MODULES.filter((m) => m.includes(":")))(
    "keeps the default event of module %s",
    (module) => {
      const event = defaultEvent(module, "mydata sync failed");
      const { attributes } = redactRemote("m", { event });
      expect(attributes.event).toBe(event);
    },
  );

  const dottedName = Array.from({ length: 10 }, () => "abcdefghij").join(".");

  it.each([
    "job:mydata-sync.mydata-sync-failed",
    `${"a".repeat(20)}.b-${"c".repeat(20)}`,
    dottedName,
  ])("keeps event %s", (event) => {
    const { attributes } = redactRemote("m", { event });
    expect(attributes.event).toBe(event);
  });

  it("keeps queue, errorCode and status", () => {
    const { attributes } = redactRemote("m", {
      queue: "build-accountant-package",
      errorCode: "DIRECT_SUBMISSION_DISABLED",
      status: "FAILED_RETRYABLE",
    });
    expect(attributes).toEqual({
      queue: "build-accountant-package",
      errorCode: "DIRECT_SUBMISSION_DISABLED",
      status: "FAILED_RETRYABLE",
    });
  });

  it.each([
    ["event", "Has Spaces"],
    ["event", "billing.123456789012"],
    ["event", "a".repeat(24)],
    ["module", Array.from({ length: 65 }, () => "ab").join("-")],
    ["errorCode", "bad code"],
    ["queue", "a/b"],
    ["status", "jane@example.com"],
  ])("drops %s %s", (key, value) => {
    const { attributes } = redactRemote("m", { [key]: value });
    expect(attributes).not.toHaveProperty(key);
    expect(attributes.droppedKeys).toContain(key);
  });

  describe("jobId", () => {
    it.each([
      "42",
      "1234567",
      ...SCHEDULES.map((s) => `repeat:${s.id}:1734300000000`),
      "repeat:abc123:1734300000000",
      "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
    ])("keeps jobId %s", (jobId) => {
      const { attributes } = redactRemote("m", { jobId });
      expect(attributes.jobId).toBe(jobId);
    });

    it.each([
      "a b",
      "x@y.com",
      "a".repeat(65),
      "sk1234567890abcdefghijklmnop",
      "repeat:sk1234567890abcdefghijklmnop:1734300000000",
      "EL987654321",
      "tokCNRY2_1234567890_abcdef_9876543210_zzzz",
    ])("drops jobId %s", (jobId) => {
      const { attributes } = redactRemote("m", { jobId });
      expect(attributes).not.toHaveProperty("jobId");
      expect(attributes.droppedKeys).toContain("jobId");
    });

    it.each([
      "repeat:mydata-sync-3f2b8c1e-aaaa-4bbb-8ccc-1234567890ab:1734300000000",
      "repeat:send-reminders-3f2b8c1e-aaaa-4bbb-8ccc-1234567890ab:1734300000",
    ])("keeps per-org scheduler job id %s", (jobId) => {
      const { attributes } = redactRemote("job scheduled", { jobId });
      expect(attributes.jobId).toBe(jobId);
    });

    it("keeps a real 69-character scheduler job id", () => {
      const jobId =
        "repeat:mydata-sync-3f2b8c1e-aaaa-4bbb-8ccc-1234567890ab:1734300000000";
      expect(jobId).toHaveLength(69);
      expect(redactRemote("m", { jobId }).attributes.jobId).toBe(jobId);
    });

    it.each([
      "repeat:abcdefghijklmnopqrstuvwxyz0123:1734300000000",
      "repeat:sk1234567890abcdefghijklmnop-x:1734300000000",
      "repeat:mydata-sync-3f2b8c1e-aaaa-4bbb-8ccc-1234567890ab-extra-extra-extra:12",
      "repeat:a b:1734300000000",
    ])("drops scheduler-shaped job id %s", (jobId) => {
      const { attributes } = redactRemote("job scheduled", { jobId });
      expect(attributes).not.toHaveProperty("jobId");
      expect(attributes.droppedKeys).toContain("jobId");
    });

    it("drops a scheduler id whose segment is over 100 characters", () => {
      const segment = Array.from({ length: 12 }, () => "abcdefghij").join("-");
      const jobId = `repeat:${segment}:1734300000000`;

      expect(segment.length).toBeGreaterThan(100);
      expect(jobId.length).toBeGreaterThan(64);

      const { attributes } = redactRemote("job scheduled", { jobId });

      expect(attributes).not.toHaveProperty("jobId");
      expect(attributes.droppedKeys).toContain("jobId");
    });

    it("keeps a scheduler id whose hyphen-chunked segment is within 100", () => {
      const segment = Array.from({ length: 9 }, () => "abcdefghij").join("-");
      const jobId = `repeat:${segment}:1734300000000`;

      expect(segment.length).toBe(98);
      expect(jobId.length).toBeGreaterThan(64);
      expect(redactRemote("job scheduled", { jobId }).attributes.jobId).toBe(
        jobId,
      );
    });
  });

  describe("defaultEvent length", () => {
    const slugify = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

    it("cuts a long slug at a hyphen and stays within 128 characters", () => {
      const message = Array.from(
        { length: 40 },
        (_, i) => "abc" + String.fromCharCode(97 + (i % 26)),
      ).join(" ");

      const event = defaultEvent("ai-settings", message);

      expect(event.length).toBeLessThanOrEqual(128);
      expect(event.startsWith("ai-settings.")).toBe(true);
      expect(event.endsWith("-")).toBe(false);

      const slugPart = event.slice("ai-settings.".length);
      expect(slugify(message).startsWith(slugPart + "-")).toBe(true);

      const { attributes } = redactRemote("m", { event });
      expect(attributes.event).toBe(event);
    });

    it("stays within 128 characters for a 300 character word", () => {
      const event = defaultEvent("ai-settings", "a".repeat(300));
      expect(event.length).toBeLessThanOrEqual(128);
    });

    it("falls back to log for an empty message", () => {
      expect(defaultEvent("x", "")).toBe("x.log");
    });

    it.each(["m".repeat(130), "a".repeat(125)])(
      "stays within 128 characters for a very long module name (%#)",
      (module) => {
        expect(
          defaultEvent(module, "mydata sync failed").length,
        ).toBeLessThanOrEqual(128);
      },
    );

    it("keeps a short message slug whole", () => {
      expect(defaultEvent("x", "mydata sync failed")).toBe(
        "x.mydata-sync-failed",
      );
    });
  });
});
