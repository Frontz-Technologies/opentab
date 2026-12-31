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
 * Only a missing session throws (`Unauthorized`). A retry with the same
 * `idempotencyKey` gets the first answer and changes nothing.
 */
export async function runAction<N extends CapabilityName>(
  name: N,
  rawInput: unknown,
  options: { idempotencyKey?: string } = {},
): Promise<CapabilityResult<CapabilityOutput<N>>> {
  const ctx = await contextForWeb();
  return run(name, rawInput, {
    ...ctx,
    idempotencyKey: options.idempotencyKey ?? null,
  }) as Promise<CapabilityResult<CapabilityOutput<N>>>;
}
