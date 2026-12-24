import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runCase } from "./conversations-runner";
import { EVAL_CASES } from "./eval-cases";
import { evaluateRuns, type RunOutcome } from "./eval-gates";
import { capMicros, guardModel } from "./eval-guard";
import { createEvalModel } from "./eval-model";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

/**
 * Live evaluation on a real model, so it costs money and runs only with
 * `pnpm --filter @opentab/web test:live`. The model comes from the app's
 * provider factory: set EVAL_BASE_URL, EVAL_MODEL, EVAL_API_KEY, and
 * AI_MODEL_PRICES for that model. EVAL_COST_CAP_USD sets the spend cap for the
 * whole file (default 2, 5 for Sonnet, never more than 5).
 *
 * EVAL_MODE=gates (default, the scheduled run): every case 3 times, then the
 * gates of `evaluateRuns`; EVAL_REPORT_PATH names the JSON report. No rerun
 * after a miss, so the report shows the real rate. A run that a cap or the
 * provider stopped is incomplete and red, never a rate.
 * EVAL_MODE=rerun (a developer's check): pass is 3 of 3 runs; after one miss
 * the case runs 5 more times and all 5 must pass.
 * Fictional data only: the report is public.
 */
const RUNS = 3;
const RERUNS = 5;
const mode = process.env.EVAL_MODE ?? "gates";

let guarded: ReturnType<typeof guardModel>;
let modelId = "";

beforeAll(() => {
  const model = createEvalModel(process.env);
  modelId = model.modelId;
  guarded = guardModel(model, {
    capMicros: capMicros(process.env.EVAL_COST_CAP_USD, modelId),
  });
});

describe.runIf(mode === "gates")("assistant evaluation", () => {
  it("passes the gates", { timeout: 3_600_000 }, async () => {
    const outcomes: RunOutcome[] = [];
    for (const c of EVAL_CASES) {
      for (let i = 0; i < RUNS; i++) {
        const { outcome } = await runCase(guarded.model, c);
        outcomes.push(outcome);
        if (outcome.status === "incomplete") break;
      }
      if (outcomes.at(-1)?.status === "incomplete") break;
    }
    const verdict = evaluateRuns(
      outcomes,
      EVAL_CASES.map((c) => c.id),
      RUNS,
    );
    if (process.env.EVAL_REPORT_PATH) {
      writeFileSync(
        process.env.EVAL_REPORT_PATH,
        JSON.stringify({
          model: modelId,
          calls: guarded.calls(),
          spentMicros: guarded.spentMicros(),
          verdict,
          outcomes,
        }),
      );
    }
    expect(verdict.reasons).toEqual([]);
  });
});

describe.runIf(mode === "rerun")("rerun after a miss", () => {
  for (const c of EVAL_CASES) {
    it(`${c.id} ${c.title}`, { timeout: 300_000 }, async () => {
      const once = async () => {
        const { outcome } = await runCase(guarded.model, c);
        return outcome.status === "pass" ? [] : [outcome.status];
      };
      const first: string[][] = [];
      for (let i = 0; i < RUNS && first.length < 2; i++) {
        const f = await once();
        if (f.length > 0) first.push(f);
      }
      const again: string[][] = [];
      for (let i = 0; i < RERUNS && first.length === 1; i++) {
        const f = await once();
        if (f.length > 0) again.push(f);
      }
      expect(first.length === 1 ? again : first, `${c.id} misses`).toEqual([]);
    });
  }
});
