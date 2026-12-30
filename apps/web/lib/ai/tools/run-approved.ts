import { createProposals, registry } from "@/lib/capabilities";
import type { ExecutionContext } from "@/lib/capabilities";

/**
 * Runs a write the person has just approved on its chat card, as an approved
 * proposal: the same checks, activity and audit row as any other write of the
 * assistant. Throws with a text the model can act on when nothing was written.
 */
export async function runApproved<T>(
  ctx: ExecutionContext,
  name: string,
  input: unknown,
): Promise<T> {
  const { propose, runProposal } = createProposals(registry);
  // The chat already asked: never "auto", which would record no user approval.
  const asked = await propose({ ...ctx, approvalMode: "manual" }, name, input);
  if (asked.status !== "pending") throw new Error(reason(asked));
  const done = await runProposal(
    { ...ctx, channel: "web", actor: { kind: "user" } },
    { id: asked.id, revision: asked.revision },
  );
  if (done.status !== "done") throw new Error(reason(done));
  return done.data as T;
}

const reason = (out: { status: string; error?: unknown }) =>
  (out.error as { message?: string } | undefined)?.message ??
  `Nothing was saved (${out.status}). Read the data again before trying.`;
