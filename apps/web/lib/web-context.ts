// The capability context of the signed-in user. Only the web imports this: it
// loads the session, which jobs and the worker must not.
import { cache } from "react";
import { getPrincipalContext } from "@/lib/authorize";
import {
  buildContext,
  execute,
  type BuildContextInput,
  type CapabilityName,
  type CapabilityOutput,
  type CapabilityResult,
  type ExecutionContext,
} from "@/lib/capabilities";
import { getCountryProvider } from "@/lib/country";
import { currentTraceId } from "@/lib/logging";

/** Read once per request; the facts all come with the session. */
const webFacts = cache(async (): Promise<BuildContextInput> => {
  const facts = await getPrincipalContext();
  return {
    ...facts,
    defaultTimeZone: getCountryProvider(facts.countryCode).defaultTimeZone,
    traceId: currentTraceId() ?? null,
  };
});

/** Context for the signed-in user. Throws `Unauthorized` with no session. */
export async function contextForWeb(): Promise<ExecutionContext> {
  return buildContext(await webFacts());
}

/** Context for the chat assistant acting for the signed-in user. */
export async function contextForAgent(opts: {
  threadId: string | null;
  approvalMode?: ExecutionContext["approvalMode"];
}): Promise<ExecutionContext> {
  return buildContext({
    ...(await webFacts()),
    actor: { kind: "agent", threadId: opts.threadId },
    channel: "agent",
    approvalMode: opts.approvalMode,
  });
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
  return execute(name, rawInput, {
    ...ctx,
    idempotencyKey: options.idempotencyKey ?? null,
  });
}
