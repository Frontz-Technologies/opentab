import { registry } from "../registry";
import { createProposals } from "./service";

export const { propose, editProposal, runProposal } = createProposals(registry);
export { createProposals, withdrawOpen } from "./service";
export type { Outcome } from "./service";
export { countOpenMcp, listOpenMcp, outcomeOf, viewOf } from "./store";

export type { ProposalStatus, ProposalView } from "./store";
