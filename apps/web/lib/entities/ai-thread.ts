import { z } from "zod";

/**
 * POST /api/ai/chat body: thread id and one new message. Strict, so a client
 * sending a messages history is refused; message checked against the thread.
 */
export const chatRequestSchema = z
  .object({
    id: z.string().uuid(),
    message: z.unknown(),
  })
  .strict();

export const threadIdSchema = z.object({ id: z.string().uuid() }).strict();

export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type ThreadIdInput = z.infer<typeof threadIdSchema>;
