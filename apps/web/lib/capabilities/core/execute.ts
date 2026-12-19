import { contextForWeb, type ExecutionContext } from "./context";
import { createExecutor, type ExecuteOptions } from "./executor";
import type { CapabilityResult } from "./errors";
import { registry } from "../registry";

const run = createExecutor(registry);

/** Runs a registered capability. Returns an error result, never throws one. */
export function execute(
  name: string,
  rawInput: unknown,
  ctx: ExecutionContext,
  opts?: ExecuteOptions,
): Promise<CapabilityResult<unknown>> {
  return run(name, rawInput, ctx, opts);
}

/**
 * Entry for a server action: builds the web context and runs the capability.
 * Only a missing session throws (`Unauthorized`).
 */
export async function runAction(
  name: string,
  rawInput: unknown,
): Promise<CapabilityResult<unknown>> {
  return run(name, rawInput, await contextForWeb());
}
