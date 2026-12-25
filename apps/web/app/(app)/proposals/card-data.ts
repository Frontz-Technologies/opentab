import "server-only";
import { z } from "zod";
import {
  CAPABILITY_ERROR_CODES,
  registry,
  runAction,
  type CapabilityErrorDto,
  type Outcome,
} from "@/lib/capabilities";
import type {
  CardModel,
  ErrorView,
  LoadReply,
  Prim,
  Reply,
} from "@/components/ai/proposal-model";

const uuid = z.uuid();

export const invalid: ErrorView = { code: "invalid_input" };

/** The code, and the demo reason; the English message never leaves. */
export function errorView(e: CapabilityErrorDto): ErrorView {
  const code = (CAPABILITY_ERROR_CODES as readonly string[]).includes(e.code)
    ? e.code
    : "internal";
  if (e.issues?.some((i) => i.path === "reason" && i.message === "demo"))
    return { code, reason: "demo" };
  const field = e.issues?.find((i) =>
    /^[A-Za-z][\w.]{0,63}$/.test(i.path),
  )?.path;
  return field ? { code, field } : { code };
}

/** How an answer of the proposals service reads on the card. */
export function replyOf(o: Outcome): Reply {
  if (o.status === "done") return { ok: true, result: "done" };
  if (o.status === "closed") return { ok: true, result: "reload" };
  if (o.status === "edited") return { ok: true, result: "saved" };
  if (o.status === "changed") return { ok: true, result: "changed" };
  const code =
    o.status === "not_found"
      ? "not_found"
      : o.status === "too_large"
        ? "output_too_large"
        : "internal";
  return {
    ok: false,
    error: o.status === "failed" ? errorView(o.error) : { code },
  };
}

/** Kinds of record whose name is read, and the page of one record. */
const RECORD_PAGES = { contact: "/contacts", product: "/products" } as const;

async function recordOf(
  entity: string,
  input: Record<string, unknown>,
): Promise<CardModel["record"]> {
  const id = input.id;
  if (id === undefined) return { state: "none" };
  if (!(entity in RECORD_PAGES)) return { state: "unread" };
  if (!uuid.safeParse(id).success) return { state: "failed" };
  const kind = entity as keyof typeof RECORD_PAGES;
  const r = await runAction("get_record_name", {
    entity: kind,
    id: id as string,
  });
  return r.ok
    ? { state: "found", name: r.data.name, href: `${RECORD_PAGES[kind]}/${id}` }
    : { state: "failed" };
}

/** Who proposed it: the assistant (chat), or a connected app by the name it gave. */
function sourceOf(v: {
  channel: "agent" | "mcp";
  clientName: string | null;
  clientHost: string | null;
  clientHostVerified: boolean;
}): CardModel["source"] {
  return v.channel === "mcp"
    ? {
        kind: "app",
        host: v.clientHost,
        verified: v.clientHostVerified,
        name: v.clientName,
      }
    : { kind: "assistant" };
}

/** The card of one proposal of this user: the row, and the record's name from the database. */
export async function loadCard(id: string): Promise<LoadReply> {
  if (!uuid.safeParse(id).success)
    return { ok: false, error: { code: "not_found" } };
  const r = await runAction("get_proposal", { id });
  if (!r.ok) return { ok: false, error: errorView(r.error) };
  const v = r.data;
  const def = registry.get(v.capability);
  const entity = def?.entity ?? v.capability;
  const input = (v.input ?? {}) as Record<string, unknown>;
  const flat = Object.values(input).every(
    (x) => x === null || ["string", "number", "boolean"].includes(typeof x),
  );
  return {
    ok: true,
    card: {
      id: v.id,
      revision: v.revision,
      status: v.status,
      entity,
      operation: def?.operation ?? "act",
      record: await recordOf(entity, input),
      diff: v.tooLarge ? {} : v.diff,
      tooLarge: v.tooLarge,
      fields: flat && !v.tooLarge ? (input as Record<string, Prim>) : null,
      source: sourceOf(v),
      note: v.note,
      failed: v.error !== null,
    },
  };
}
