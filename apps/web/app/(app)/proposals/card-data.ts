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
  const demo = e.issues?.some(
    (i) => i.path === "reason" && i.message === "demo",
  );
  return demo ? { code, reason: "demo" } : { code };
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

/** The read that names a record, by entity. No reader means Approve stays off. */
const NAME_READS = { contact: "get_contact", product: "get_product" } as const;

async function recordOf(
  entity: string,
  input: Record<string, unknown>,
): Promise<CardModel["record"]> {
  const id = input.id;
  if (id === undefined) return { state: "none" };
  const read = NAME_READS[entity as keyof typeof NAME_READS];
  if (!read || !uuid.safeParse(id).success) return { state: "failed" };
  const r = await runAction(read, {
    id,
    ...(entity === "contact" && { fields: ["name"] }),
  } as never);
  if (r.ok)
    return {
      state: "found",
      name: (r.data as { name?: string | null }).name ?? "",
    };
  return { state: "failed" };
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
      fields: flat ? (input as Record<string, Prim>) : null,
      note: v.note,
      failed: v.error !== null,
    },
  };
}
