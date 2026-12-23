import type { LanguageModelV4CallOptions } from "@ai-sdk/provider";

/**
 * A stream that ends without a usage report (Stop, or an error part-way) is
 * still billed by the provider. These rows store an estimate instead of zero:
 * UTF-8 bytes / 3, rounded up. That is deliberately a little high, because
 * Greek and other non-Latin text takes more tokens per byte than English.
 */
const BYTES_PER_TOKEN = 3;

const bytes = (value: unknown): number =>
  Buffer.byteLength(
    typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
    "utf8",
  );

export const tokensFromBytes = (n: number): number =>
  Math.ceil(n / BYTES_PER_TOKEN);

/** Bytes of what the call sends: system prompt, text, tool calls and results, tool definitions. Files (base64) are never counted. */
export function promptBytes(
  params: Pick<LanguageModelV4CallOptions, "prompt" | "tools">,
): number {
  let total = params.tools ? bytes(params.tools) : 0;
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
    }
  }
  return total;
}

/** Bytes a stream part adds to the answer: text, reasoning and tool input. */
export function partBytes(part: { type: string; delta?: unknown }): number {
  return part.type === "text-delta" ||
    part.type === "reasoning-delta" ||
    part.type === "tool-input-delta"
    ? bytes(part.delta)
    : 0;
}
