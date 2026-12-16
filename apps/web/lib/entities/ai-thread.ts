import { z } from "zod";

/**
 * Body of `POST /api/ai/chat`: a thread id and the one new message. Strict,
 * so a client that still sends a `messages` history is refused. The message
 * is checked against the stored thread, not here.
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
