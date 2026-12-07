import { createRateLimiter } from "@/lib/ai-shared";

export const aiRateLimiter = createRateLimiter({
  max: 20,
  windowMs: 60_000,
});
