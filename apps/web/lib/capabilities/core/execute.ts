import { contextForWeb, type ExecutionContext } from "./context";
import { createExecutor, type ExecuteOptions } from "./executor";
import type { CapabilityResult } from "./errors";
import {
  registry,
  type CapabilityName,
  type CapabilityOutput,
} from "../registry";

const run = createExecutor(registry);

/** Runs a registered capability. Returns an error result, never throws one. */
export function execute<N extends CapabilityName>(
  name: N,
  rawInput: unknown,
  ctx: ExecutionContext,
  opts?: ExecuteOptions,
): Promise<CapabilityResult<CapabilityOutput<N>>> {
  return run(name, rawInput, ctx, opts) as Promise<
    CapabilityResult<CapabilityOutput<N>>
  >;
}

/**
 * Entry for a server action: builds the web context and runs the capability.
 * Only a missing session throws (`Unauthorized`).
 */
export async function runAction<N extends CapabilityName>(
  name: N,
  rawInput: unknown,
): Promise<CapabilityResult<CapabilityOutput<N>>> {
  return run(name, rawInput, await contextForWeb()) as Promise<
    CapabilityResult<CapabilityOutput<N>>
  >;
}
