import type { UIMessage } from "ai";
import type { ExecutionContext } from "../core/context";
import { proposalOutcomes } from "./outcomes";
import { createLogger } from "@/lib/logging";

const log = createLogger("proposal-history");

/** The proposal a finished tool call stored, if it made one. */
function proposalOf(part: UIMessage["parts"][number]): string | null {
  if (!("output" in part) || part.state !== "output-available") return null;
  const id = (part.output as { proposalId?: unknown } | null)?.proposalId;
  return typeof id === "string" ? id : null;
}

const UNKNOWN = {
  status: "unknown",
  message:
    "Whether this was done could not be read. Do not propose it again without asking the user.",
};

/**
 * The history as the model should read it: a call that stored a proposal
 * answers with what became of it, not with "waiting". The stored thread stays
 * as it is.
 */
export async function withProposalOutcomes(
  messages: UIMessage[],
  ctx: ExecutionContext,
): Promise<UIMessage[]> {
  const ids = messages.flatMap((m) =>
    m.parts.flatMap((p) => proposalOf(p) ?? []),
  );
  if (ids.length === 0) return messages;
  let found: Awaited<ReturnType<typeof proposalOutcomes>> | undefined;
  try {
    found = await proposalOutcomes(ctx, ids);
  } catch {
    log.warn("proposal outcomes could not be read", {
      orgId: ctx.principal.orgId,
    });
  }
  return messages.map((m) => ({
    ...m,
    parts: m.parts.map((part) => {
      const id = proposalOf(part);
      if (!id) return part;
      const outcome = found?.get(id) ?? UNKNOWN;
      return {
        ...part,
        output: { proposalId: id, ...outcome },
      } as typeof part;
    }),
  }));
}
