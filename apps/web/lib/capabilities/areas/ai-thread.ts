import { z } from "zod";
import { deleteThread, listThreads, loadThread } from "@/lib/ai-threads";
import { threadIdSchema } from "@/lib/entities";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError } from "../core/errors";

const threadEntity = defineEntity({
  name: "ai_thread",
  title: "Assistant thread",
  description: "A saved assistant conversation, private to its user.",
  singleton: false,
});

// Every capability reads or writes only the caller's own threads: the user
// comes from the principal, never the input.
const listAiThreads = defineCapability({
  name: "list_ai_threads",
  entity: "ai_thread",
  operation: "search",
  effect: "read",
  title: "List assistant threads",
  description: "The signed-in user's saved assistant threads, newest first.",
  input: z.object({}).strict(),
  output: z.object({
    threads: z.array(
      z.object({ id: z.string(), title: z.string(), updatedAt: z.string() }),
    ),
  }),
  risk: "R0",
  permission: "self.manage",
  surfaces: ["web"],
  handler: async (ctx) => ({
    threads: await listThreads(
      ctx.principal.orgId,
      ctx.principal.userId,
      ctx.db,
    ),
  }),
});

const getAiThread = defineCapability({
  name: "get_ai_thread",
  entity: "ai_thread",
  operation: "get",
  effect: "read",
  title: "Open an assistant thread",
  description: "One of the signed-in user's threads, with its messages.",
  input: threadIdSchema,
  output: z.object({
    id: z.string(),
    title: z.string(),
    messages: z.array(z.unknown()),
  }),
  risk: "R0",
  permission: "self.manage",
  surfaces: ["web"],
  handler: async (ctx, { id }) => {
    const thread = await loadThread(
      ctx.principal.orgId,
      ctx.principal.userId,
      id,
      ctx.db,
    );
    if (!thread) throw new CapabilityError("not_found", "Thread not found");
    return thread;
  },
});

const deleteAiThread = defineCapability({
  name: "delete_ai_thread",
  entity: "ai_thread",
  operation: "delete",
  effect: "write",
  title: "Delete an assistant thread",
  description: "Permanently deletes one of the signed-in user's threads.",
  input: threadIdSchema,
  output: z.object({ id: z.string() }),
  // A permanent delete stays on the web.
  risk: "R3",
  permission: "self.manage",
  surfaces: ["web"],
  handler: async (ctx, { id }) => {
    const done = await deleteThread(
      ctx.principal.orgId,
      ctx.principal.userId,
      id,
      ctx.db,
    );
    if (!done) throw new CapabilityError("not_found", "Thread not found");
    return { id };
  },
});

export const aiThreadArea = {
  entities: [threadEntity],
  capabilities: [listAiThreads, getAiThread, deleteAiThread],
};
