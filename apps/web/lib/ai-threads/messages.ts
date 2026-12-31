import type { UIMessage } from "ai";
import { hasVisibleText } from "@/lib/visible-text";
import { AI_THREAD_LIMITS } from "./limits";
import type { MergeResult } from "./types";

type Part = UIMessage["parts"][number];

const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToolPart(part: unknown): part is Record<string, unknown> {
  return (
    isRecord(part) &&
    typeof part.type === "string" &&
    (part.type.startsWith("tool-") || part.type === "dynamic-tool")
  );
}

function stateOf(part: unknown): unknown {
  return isRecord(part) ? part.state : undefined;
}

/** Zero-width space, joiners, word joiner, BOM, directional marks. */
const INVISIBLE = /[\u200B-\u200F\u2060\uFEFF]/g;

/** NUL cannot be stored in a PostgreSQL text column, and is never real text. */
function stripNul(text: string): string {
  return text.replaceAll("\u0000", "");
}

/**
 * Thread title: the first user text, whitespace collapsed, cut to the limit
 * by whole characters as the user sees them (an emoji is never split).
 */
export function deriveTitle(text: string): string {
  const collapsed = stripNul(text).replace(/\s+/g, " ").trim();
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(collapsed), (s) => s.segment)
    .slice(0, AI_THREAD_LIMITS.maxTitleChars)
    .join("");
}

/**
 * Drops what must not be stored: tool calls that never finished, and
 * assistant messages left with nothing to show. Streaming text is marked done.
 */
export function sanitizeForSave(messages: UIMessage[]): UIMessage[] {
  const result: UIMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      result.push(message);
      continue;
    }
    const parts = message.parts
      .filter(
        (part) =>
          !isToolPart(part) ||
          (stateOf(part) !== "input-streaming" &&
            stateOf(part) !== "input-available"),
      )
      .map((part) =>
        (part.type === "text" || part.type === "reasoning") &&
        stateOf(part) === "streaming"
          ? ({ ...part, state: "done" } as Part)
          : part,
      );
    if (parts.every((part) => part.type === "step-start")) continue;
    result.push({ ...message, parts });
  }
  return result;
}

function userTextOf(incoming: Record<string, unknown>): string | null {
  if (!Array.isArray(incoming.parts)) return null;
  let text = "";
  for (const part of incoming.parts) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string")
      text += part.text;
  }
  text = stripNul(text);
  // Spaces and invisible marks alone are an empty message; the text is kept as is.
  return hasVisibleText(text) ? text : null;
}

function mergeUserMessage(
  stored: UIMessage[],
  incoming: Record<string, unknown>,
): MergeResult {
  const text = userTextOf(incoming);
  if (text === null) return { ok: false, code: "bad_message" };
  if (Array.from(text).length > AI_THREAD_LIMITS.maxUserTextChars)
    return { ok: false, code: "too_long" };
  const id = incoming.id as string;
  if (stored.some((message) => message.id === id))
    return { ok: false, code: "duplicate_id" };
  // One slot is kept free for the reply.
  if (stored.length + 2 > AI_THREAD_LIMITS.maxMessages)
    return { ok: false, code: "thread_full" };

  return {
    ok: true,
    messages: [
      ...stored,
      { id, role: "user", parts: [{ type: "text", text }] },
    ],
  };
}

/**
 * Applies one browser message to the stored history. Trusts only new user
 * text.
 */
export function mergeIncomingMessage(
  stored: UIMessage[],
  incoming: unknown,
): MergeResult {
  if (
    !isRecord(incoming) ||
    typeof incoming.id !== "string" ||
    !MESSAGE_ID.test(incoming.id)
  )
    return { ok: false, code: "bad_message" };
  if (incoming.role === "user") return mergeUserMessage(stored, incoming);
  return { ok: false, code: "bad_role" };
}

/**
 * Puts this turn's reply into the thread. Replaces the same id, else inserts
 * after the message it answers.
 */
export function placeReply(
  current: UIMessage[],
  reply: UIMessage,
  afterId: string,
): UIMessage[] {
  const own = current.findIndex((message) => message.id === reply.id);
  if (own >= 0) return current.map((m, i) => (i === own ? reply : m));
  const after = current.findIndex((message) => message.id === afterId);
  if (after < 0) return [...current, reply];
  return [...current.slice(0, after + 1), reply, ...current.slice(after + 1)];
}

/**
 * Note on a kept reply: plain English for the model; the code lets the chat show
 * it translated (ai.threads.notes.<code>).
 */
export function replyNote(code: "shortened" | "tooLong"): Part {
  return {
    type: "text",
    text:
      code === "shortened"
        ? "[Reply shortened because it was too long.]"
        : "[Reply too long to keep.]",
    providerMetadata: { opentab: { note: code } },
  };
}

function isProposalCard(part: Part): boolean {
  const output = "output" in part ? part.output : undefined;
  return isRecord(output) && typeof output.proposalId === "string";
}

/**
 * A reply over the hard limit is shrunk, not dropped. The card of a proposal
 * stays: its output holds only the id and a note.
 */
export function shortenReply(reply: UIMessage): UIMessage {
  const limit = AI_THREAD_LIMITS.shortenedTextChars;
  let cut = false;
  const parts = reply.parts.map((part): Part => {
    if (part.type === "text" && Array.from(part.text).length > limit) {
      cut = true;
      return { ...part, text: Array.from(part.text).slice(0, limit).join("") };
    }
    if (
      isToolPart(part) &&
      stateOf(part) === "output-available" &&
      !isProposalCard(part)
    ) {
      return { ...part, output: { truncated: true } } as Part;
    }
    return part;
  });
  if (cut) parts.push(replyNote("shortened"));
  return { ...reply, parts };
}
