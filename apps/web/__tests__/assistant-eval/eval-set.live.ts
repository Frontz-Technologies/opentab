import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runCase } from "./conversations-runner";
import { EVAL_CASES } from "./eval-cases";
import { evaluateRuns, type RunOutcome } from "./eval-gates";
import { capMicros, guardModel } from "./eval-guard";
import { createEvalModel } from "./eval-model";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

/**
 * The scheduled evaluation: every case 3 times on a real model, then the gates
 * of `evaluateRuns`. No rerun after a miss, so the report shows the real rate.
 * A run that a cap or the provider stopped is incomplete and red, never a rate.
 * Set EVAL_BASE_URL, EVAL_MODEL, EVAL_API_KEY; EVAL_REPORT_PATH names the JSON
 * report. Fictional data only: the report is public.
 */
const RUNS = 3;

describe("assistant evaluation", () => {
  it("passes the gates", { timeout: 3_600_000 }, async () => {
    const model = createEvalModel(process.env);
    const guarded = guardModel(model, {
      capMicros: capMicros(process.env.EVAL_COST_CAP_USD),
    });
    const outcomes: RunOutcome[] = [];
    for (const c of EVAL_CASES) {
      for (let i = 0; i < RUNS; i++) {
        const { outcome } = await runCase(guarded.model, c);
        outcomes.push(outcome);
        if (outcome.status === "incomplete") break;
      }
      if (outcomes.at(-1)?.status === "incomplete") break;
    }
    const verdict = evaluateRuns(outcomes);
    if (process.env.EVAL_REPORT_PATH) {
      writeFileSync(
        process.env.EVAL_REPORT_PATH,
        JSON.stringify({
          model: model.modelId,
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
