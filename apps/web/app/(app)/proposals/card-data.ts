import "server-only";
import { z } from "zod";
import {
  CAPABILITY_ERROR_CODES,
  registry,
  type CapabilityErrorDto,
  type Outcome,
} from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";
import { purchaseErrorKey, saleErrorKey } from "@/lib/invoicing/client";
import type {
  CardModel,
  ErrorView,
  LoadReply,
  Reply,
} from "@/components/ai/proposal-model";
import { flatFields } from "./flat-input";

const uuid = z.uuid();

export const invalid: ErrorView = { code: "invalid_input" };

/** Issue paths that say something about a refusal and name no field. */
const NOT_A_FIELD = new Set(
  "reason line remaining minimum documentId periodStart periodEnd".split(" "),
);

/** The code, the field and why, as keys; the English message never leaves. */
export function errorView(e: CapabilityErrorDto, entity?: string): ErrorView {
  const code = (CAPABILITY_ERROR_CODES as readonly string[]).includes(e.code)
    ? e.code
    : "internal";
  const why = e.issues?.find((i) => i.path === "reason")?.message;
  if (why === "demo") return { code, reason: "demo" };
  const field = e.issues?.find(
    (i) => !NOT_A_FIELD.has(i.path) && /^[A-Za-z][\w.]{0,63}$/.test(i.path),
  )?.path;
  const refusal = why === undefined ? undefined : refusalOf(e, entity);
  return { code, ...(field && { field }), ...(refusal && { refusal }) };
}

/** A refusal of these is worded as an expense's. */
const PURCHASES = new Set(["bill", "supplier_credit"]);

/** The words the document screens use for a refusal of the books, when they have some. */
function refusalOf(
  e: CapabilityErrorDto,
  entity?: string,
): ErrorView["refusal"] {
  const keyOf = PURCHASES.has(entity ?? "") ? purchaseErrorKey : saleErrorKey;
  const { key, amount, line, start, end } = keyOf(e);
  if (key === "generic") return undefined;
  return {
    key,
    ...(amount !== undefined && { amount }),
    ...(line !== undefined && { line }),
    ...(start !== undefined && { start, end }),
  };
}

/** How an answer of the proposals service reads on the card. */
export function replyOf(o: Outcome, entity?: string): Reply {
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
    error: o.status === "failed" ? errorView(o.error, entity) : { code },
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

/** The kind of record a proposal writes, "" when it cannot be read. */
export async function entityOfProposal(id: string): Promise<string> {
  const r = await runAction("get_proposal", { id });
  if (!r.ok) return "";
  return registry.get(r.data.capability)?.entity ?? "";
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
      fields: v.tooLarge ? null : flatFields(input),
      source: sourceOf(v),
      note: v.note,
      failed: v.error !== null,
    },
  };
}
