import { z } from "zod";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";
import { isMcpEnabled } from "@/lib/mcp";
import {
  countOpenMcp,
  listOpenMcp,
  readRow,
  rejectRow,
  viewOf,
} from "../proposals/store";

const proposalEntity = defineEntity({
  name: "proposal",
  title: "Proposal",
  description: "A change the assistant proposed and the user decides on.",
  singleton: false,
});

const fact = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const proposalOutput = z.object({
  id: z.uuid(),
  capability: z.string(),
  status: z.enum(["pending", "done", "rejected", "withdrawn", "expired"]),
  revision: z.number().int(),
  channel: z.enum(["agent", "mcp"]),
  clientName: z.string().nullable(),
  clientHost: z.string().nullable(),
  clientHostVerified: z.boolean(),
  diff: z.record(z.string(), z.object({ before: fact, after: fact })),
  tooLarge: z.boolean(),
  input: z.unknown(),
  edited: z.array(z.string()),
  note: z.string().nullable(),
  error: z.string().nullable(),
});

const getProposal = defineCapability({
  name: "get_proposal",
  entity: "proposal",
  operation: "get",
  effect: "read",
  title: "Get proposal",
  description: "Reads one of the user's own proposals, as stored.",
  input: z.strictObject({ id: z.uuid() }),
  output: proposalOutput,
  risk: "R0",
  permission: "self.manage",
  surfaces: ["web"],
  handler: async (ctx, { id }) => {
    const row = await readRow(ctx.db, ctx, id);
    if (!row) throw new CapabilityError("not_found", "Proposal not found");
    return viewOf(row);
  },
});

/** The approvals page and its menu count; the assistant never reads it. */
const listProposals = defineCapability({
  name: "list_proposals",
  entity: "proposal",
  operation: "search",
  effect: "read",
  title: "List open suggestions of connected apps",
  description:
    "The open proposals of connected apps for the signed-in user, newest first, and how many there are.",
  input: z.strictObject({
    limit: z.number().int().min(1).max(50).default(50),
  }),
  output: z.object({
    items: z.array(z.object({ id: z.uuid(), clientId: z.string() })),
    total: z.number().int(),
  }),
  risk: "R0",
  permission: "self.manage",
  surfaces: ["web"],
  isAvailable: () => isMcpEnabled(),
  handler: async (ctx, { limit }) => ({
    items: await listOpenMcp(ctx.db, ctx, limit),
    total: await countOpenMcp(ctx.db, ctx),
  }),
});

/** R3 on purpose: a wrong `surfaces` entry still cannot open it to a model. */
const rejectProposal = defineCapability({
  name: "reject_proposal",
  entity: "proposal",
  operation: "act",
  action: "reject",
  target: "record",
  effect: "write",
  title: "Reject proposal",
  description: "The user declines a proposal, with an optional note.",
  input: z.strictObject({
    id: z.uuid(),
    note: z.string().trim().max(500).optional(),
  }),
  output: z.object({ id: z.uuid() }),
  risk: "R3",
  permission: "self.manage",
  surfaces: ["web"],
  // The menu counts what is still open.
  revalidate: () => ["/approvals"],
  handler: async (ctx, { id, note }) => {
    const done = await rejectRow(ctx.db, ctx, id, note || null);
    if (done) return done;
    const row = await readRow(ctx.db, ctx, id);
    throw row
      ? new CapabilityError("conflict", "This proposal is not open any more.")
      : new CapabilityError("not_found", "Proposal not found");
  },
});

export const proposalArea = {
  entities: [proposalEntity],
  capabilities: [getProposal, listProposals, rejectProposal],
};
