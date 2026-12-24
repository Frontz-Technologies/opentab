import type { ExecutionContext } from "../core/context";
import { scopeFor } from "../core/scope";
import { registry } from "../registry";
import { createProposals } from "./service";
import { withdrawRows } from "./store";

export const { propose, editProposal, runProposal } = createProposals(registry);
export { createProposals } from "./service";
export type { Outcome } from "./service";
export { outcomeOf, viewOf } from "./store";

/** A new user message in a thread withdraws the proposals still open there. */
export const withdrawOpen = (ctx: ExecutionContext, threadId: string) =>
  scopeFor(ctx).inOrg((db) => withdrawRows(db, ctx, threadId));
export type { ProposalStatus, ProposalView } from "./store";
