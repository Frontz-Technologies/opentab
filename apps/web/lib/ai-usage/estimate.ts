import type { LanguageModelMiddleware } from "ai";

type Params = Parameters<
  NonNullable<LanguageModelMiddleware["wrapStream"]>
>[0]["params"];

/** The parts of the v4 usage object that are stored. */
export type Usage = {
  inputTokens: { total: number | undefined; cacheRead: number | undefined };
  outputTokens: { total: number | undefined; reasoning: number | undefined };
};

/**
 * A call whose usage was not reported (a stopped or broken stream, or an
 * endpoint that sends no totals) is still billed by the provider. Its row
 * stores an estimate instead of zero: UTF-8 bytes, rounded up, divided by 2 for
 * the input and by 3 for the output. Both are deliberately a little high,
 * because Greek and other non-Latin text takes more tokens per byte than English. A file or image part adds the fixed `FILE_PART_TOKENS`;
 * its base64 is never read or measured.
 */
// Measured: bytes / 3 came out 16 to 25% below the billed input, because tool definitions are dense JSON.
const INPUT_BYTES_PER_TOKEN = 2;
// Measured: bytes / 3 was close to the billed output.
const OUTPUT_BYTES_PER_TOKEN = 3;

/**
 * Tokens charged per file or image part, whatever its size, so that a budget errs
 * high. Claude: an image costs up to 1,568 visual tokens, up to 4,784 on 4.7 and
 * later; a PDF page 1,500-3,000 text tokens plus up to 1,568 image tokens, so a
 * two-page invoice is about 6,100-9,100 (platform.claude.com/docs/en/build-with-claude/vision
 * and .../pdf-support). OpenAI gpt-4o: 85 + 170 per 512px tile, 765 for
 * 1024x1024 (developers.openai.com/api/docs/guides/images-vision). Known
 * exception: gpt-4o-mini counts 1024x1024 as 2833 + 4 x 5667 = 25,501 tokens.
 */
export const FILE_PART_TOKENS = 10_000;

const bytes = (value: unknown): number =>
  Buffer.byteLength(
    typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
    "utf8",
  );

const tokensFromBytes = (n: number, bytesPerToken: number): number =>
  Math.ceil(n / bytesPerToken);

/** Bytes of what the call sends (system prompt, text, tool calls and results, tool definitions) and its file parts. */
function promptSize(params: Params): { bytes: number; fileParts: number } {
  let total = params.tools ? bytes(params.tools) : 0;
  const format = params.responseFormat;
  if (format?.type === "json" && format.schema) total += bytes(format.schema);
  let fileParts = 0;
  for (const message of params.prompt) {
    if (typeof message.content === "string") {
      total += bytes(message.content);
      continue;
    }
    for (const part of message.content as { type: string }[]) {
      const p = part as Record<string, unknown>;
      if (p.type === "text" || p.type === "reasoning") total += bytes(p.text);
      else if (p.type === "tool-call") total += bytes(p.input);
      else if (p.type === "tool-result") total += bytes(p.output);
      else if (p.type === "file") fileParts++;
    }
  }
  return { bytes: total, fileParts };
}

const inputEstimate = (params: Params): number => {
  const size = promptSize(params);
  return (
    tokensFromBytes(size.bytes, INPUT_BYTES_PER_TOKEN) +
    size.fileParts * FILE_PART_TOKENS
  );
};

/** Bytes of an answer: text, reasoning and tool input. Streamed parts carry `delta`, generated ones `text` or `input`. */
export function answerBytes(part: {
  type: string;
  delta?: unknown;
  text?: unknown;
  input?: unknown;
}): number {
  switch (part.type) {
    case "text-delta":
    case "reasoning-delta":
    case "tool-input-delta":
      return bytes(part.delta);
    case "text":
    case "reasoning":
      return bytes(part.text);
    case "tool-call":
      return bytes(part.input);
    default:
      return 0;
  }
}

/** Bytes of a stream's answer. A streamed tool call is counted once: by its deltas, or by the final `tool-call` part when no deltas came. */
export function answerCounter() {
  let total = 0;
  const streamed = new Set<string>();
  return {
    add(part: { type: string; id?: string; toolCallId?: string } & object) {
      try {
        if (part.type === "tool-input-delta" && part.id) streamed.add(part.id);
        if (part.type === "tool-call" && streamed.has(part.toolCallId ?? ""))
          return;
        total += answerBytes(part);
      } catch {
        // Counting must never break the stream; the call is billed from reported totals.
      }
    },
    get: () => total,
  };
}

/**
 * Keeps every total the provider reported (a reported 0 is a real value) and
 * fills each missing total with the estimate.
 */
export function withEstimate(
  usage: Usage | undefined,
  params: Params,
  answer: number,
): Usage {
  return {
    inputTokens: {
      total: usage?.inputTokens.total ?? inputEstimate(params),
      cacheRead: usage?.inputTokens.cacheRead,
    },
    outputTokens: {
      total:
        usage?.outputTokens.total ??
        tokensFromBytes(answer, OUTPUT_BYTES_PER_TOKEN),
      reasoning: usage?.outputTokens.reasoning,
    },
  };
}
