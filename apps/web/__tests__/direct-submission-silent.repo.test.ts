import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

describe("only the send-document job can send", () => {
  const root = join(__dirname, "..");
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory()
        ? files(full)
        : full.endsWith(".ts")
          ? [full]
          : [];
    });
  }
  const jobFiles = [
    ...files(join(root, "lib/jobs")),
    ...files(join(root, "lib/worker")),
    ...files(
      join(root, "lib/country/providers/gr/integrations/mydata/inbound"),
    ),
  ];

  it("finds the job files", () => {
    expect(jobFiles.length).toBeGreaterThan(10);
  });

  it("no other job file reaches a send, retry or cancel path", () => {
    const send =
      /submit-invoice|submit-credit-note|submit-document|cancel-document|submitDocument|cancelDocument|processSendDocument|submitInvoiceThroughPlugins|submitCreditNoteThroughPlugins|cancelInvoiceOnPlugins|sendInvoices|cancelInvoice|integration-actions/;
    const offenders = jobFiles.filter((f) =>
      send.test(readFileSync(f, "utf8")),
    );
    // It obeys the switch ("direct submission off" in cancel-document.test.ts,
    // T-27 in submit-document.test.ts); a new name here needs the same proof.
    expect(offenders).toEqual([join(root, "lib/worker/send-document.ts")]);
  });
});
