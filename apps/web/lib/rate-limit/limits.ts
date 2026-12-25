import { createRateLimit } from "./limiter";

/** AI chat turns per organisation. */
export const chatRateLimit = createRateLimit({
  name: "ai-chat",
  points: 20,
  windowSec: 60,
  burst: { points: 5, windowSec: 10 },
});

/** MCP calls per user and client. */
export const mcpRateLimit = createRateLimit({
  name: "mcp",
  points: 30,
  windowSec: 60,
  burst: { points: 10, windowSec: 10 },
});

/** Exchange-rate previews per user. */
export const fxPreviewRateLimit = createRateLimit({
  name: "fx-preview",
  points: 30,
  windowSec: 60,
});

/** "Test connection" in the AI settings, per organisation; each test calls a paid provider. */
export const aiConnectionTestRateLimit = createRateLimit({
  name: "ai-connection-test",
  points: 6,
  windowSec: 60,
  burst: { points: 2, windowSec: 10 },
});
