import { createAiProvider } from "@/lib/ai/provider";
import { ORG_A } from "../helpers/tool-catalogue-db";

/**
 * The model of one run, built by the factory the app uses, so the run tests the
 * package and the request format that ship. Address, model and key come from
 * the environment; an error names the variable, never its value.
 */
export function createEvalModel(env: Record<string, string | undefined>) {
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Set ${name} to run the evaluation`);
    return value;
  };
  return createAiProvider(
    need("EVAL_API_KEY"),
    need("EVAL_MODEL"),
    need("EVAL_BASE_URL"),
    { orgId: ORG_A, feature: "chat", keySource: "org" },
  );
}
