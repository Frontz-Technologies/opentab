import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { classifyExtraction } from "@/lib/inbox/classify-extraction";
import { paidProofOf } from "@/lib/inbox/paid-proof";
import { extractReceiptData } from "@/lib/expenses/ai-extraction";
import expected from "./expected.json";

// The script needs no database: usage is not recorded and no limit applies.
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/ai-usage", async (original) => ({
  ...(await original<typeof import("@/lib/ai-usage")>()),
  meteredModel: <T>(model: T) => model,
}));

/**
 * Does the reader see proof of payment only where there is some? Made-up
 * documents, a real model: it costs money (69 calls) and is skipped without
 * OPENROUTER_API_KEY, and always in CI. From the repository root:
 *
 *   OPENROUTER_API_KEY=... pnpm --filter @opentab/web test:live receipts
 *
 * LIVE_MODEL picks the model (default Haiku 5.5). A sample that is wrong in
 * any run is run again with anthropic/claude-sonnet-5.5 and reported.
 * Pass: nothing that must not pay is paid in any run, and at most one paid
 * sample is missed in any run. Every total must be read as expected, and no
 * total where the document has none.
 *
 * RECEIPT_SAMPLES_DIR names a folder with more samples of your own: the files
 * and an expected.json like the one here. They are held to the same bar.
 */
const RUNS = 3;
const apiKey = process.env.OPENROUTER_API_KEY;
const modelId = process.env.LIVE_MODEL ?? "anthropic/claude-haiku-5.5";
const SECOND_MODEL = "anthropic/claude-sonnet-5.5";
const NOW = new Date("2026-12-20T12:00:00Z");
const ownDir = process.env.RECEIPT_SAMPLES_DIR;

type Sample = {
  file: string;
  paid: boolean;
  total: string | null;
  path: string;
};
const samplesIn = (list: typeof expected, dir: string): Sample[] =>
  list.map((sample) => ({ ...sample, path: path.join(dir, sample.file) }));

function allSamples(): Sample[] {
  const own = ownDir
    ? samplesIn(
        JSON.parse(readFileSync(path.join(ownDir, "expected.json"), "utf8")),
        ownDir,
      )
    : [];
  return [...samplesIn(expected, path.join(__dirname, "samples")), ...own];
}

type Reading = {
  paid: boolean;
  totalRight: boolean;
  total: string | null;
  status: string | undefined;
  quote: string | undefined;
};

async function read(sample: Sample, model: string): Promise<Reading> {
  const { file } = sample;
  const data = await extractReceiptData(
    readFileSync(sample.path),
    file.endsWith(".pdf") ? "application/pdf" : "image/png",
    apiKey!,
    model,
    [],
    undefined,
    undefined,
    { orgId: "receipt-eval", feature: "extraction", keySource: "org" },
  );
  // A failed call says nothing about the sample: it must not pass as unpaid.
  if (!data) throw new Error(`${file}: the model gave no reading`);
  const total = data.totalAmount === null ? null : Number(data.totalAmount);
  return {
    paid:
      paidProofOf(
        data,
        classifyExtraction(data, NOW),
        NOW.toISOString().slice(0, 10),
      ) !== null,
    status: data.paymentStatus,
    quote: data.paymentProof,
    total: data.totalAmount,
    totalRight: total === (sample.total === null ? null : Number(sample.total)),
  };
}

async function runsOf(sample: Sample, model: string): Promise<Reading[]> {
  const runs: Reading[] = [];
  for (let i = 0; i < RUNS; i++) runs.push(await read(sample, model));
  return runs;
}

describe.skipIf(!apiKey || !!process.env.CI)("sample receipts", () => {
  it("sees proof of payment only where there is some", async () => {
    process.env.FEATURE_AI_EXTRACTION = "on";
    const falsePaid: string[] = [];
    const wrongTotals: string[] = [];
    let alwaysPaid = 0;
    const samples = allSamples();
    for (const sample of samples) {
      const runs = await runsOf(sample, modelId);
      const paid = runs.map((run) => run.paid);
      if (sample.paid && paid.every(Boolean)) alwaysPaid++;
      if (!sample.paid && paid.some(Boolean)) falsePaid.push(sample.file);
      if (runs.some((run) => !run.totalRight)) wrongTotals.push(sample.file);
      if (runs.some((run) => run.paid !== sample.paid || !run.totalRight)) {
        const second = await runsOf(sample, SECOND_MODEL);
        console.log(
          `${sample.file}: ${modelId} ${JSON.stringify(runs)}, ${SECOND_MODEL} ${JSON.stringify(second)}`,
        );
      }
    }
    const paidCount = samples.filter((sample) => sample.paid).length;
    console.log(`paid in every run: ${alwaysPaid} of ${paidCount}`);
    expect(falsePaid, "paid where there is no proof").toEqual([]);
    expect(wrongTotals, "a total read wrong").toEqual([]);
    expect(alwaysPaid).toBeGreaterThanOrEqual(paidCount - 1);
  }, 3_600_000);
});
