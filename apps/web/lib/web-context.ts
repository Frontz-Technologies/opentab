// The capability context of the signed-in user. Only the web imports this: it
// loads the session, which jobs and the worker must not.
import { cache } from "react";
import { eq } from "drizzle-orm";
import { users } from "@opentab/db/schema";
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
import { db as sharedDb } from "@/lib/db";
import { currentTraceId } from "@/lib/logging";

/** Read once per request: the session and the user's zone. */
const webFacts = cache(async (): Promise<BuildContextInput> => {
  const facts = await getPrincipalContext();
  const [user] = await sharedDb
    .select({ timezone: users.timezone })
    .from(users)
    .where(eq(users.id, facts.principal.userId))
    .limit(1);
  return {
    ...facts,
    timeZone: user?.timezone,
    defaultTimeZone: getCountryProvider(facts.countryCode).defaultTimeZone,
    traceId: currentTraceId() ?? null,
    db: sharedDb,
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
