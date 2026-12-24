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

const idSchema = z.uuid();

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
export function replyOf(
  o: Outcome,
  sent: { revision: number; edit?: boolean },
): Reply {
  switch (o.status) {
    case "done":
      return { ok: true, result: "done" };
    case "changed":
      return {
        ok: true,
        result: sent.edit && o.revision > sent.revision ? "saved" : "changed",
      };
    case "closed":
      return { ok: true, result: "reload" };
    case "failed":
      return { ok: false, error: errorView(o.error) };
    case "not_found":
      return { ok: false, error: { code: "not_found" } };
    default:
      return { ok: false, error: { code: "internal" } };
  }
}

const isPrim = (v: unknown): v is Prim =>
  v === null || ["string", "number", "boolean"].includes(typeof v);

/** The read that names a record, by entity; none means Approve stays off. */
const NAME_READS: Record<string, (id: string) => Promise<string | undefined>> =
  {
    contact: async (id) => {
      const r = await runAction("get_contact", { id, fields: ["name"] });
      if (!r.ok) throw r.error;
      return r.data.name ?? undefined;
    },
    product: async (id) => {
      const r = await runAction("get_product", { id });
      if (!r.ok) throw r.error;
      return r.data.name ?? undefined;
    },
  };

async function recordOf(
  entity: string,
  input: Record<string, unknown>,
): Promise<CardModel["record"]> {
  const id = input.id;
  if (id === undefined) return { state: "none" };
  const read = NAME_READS[entity];
  if (typeof id !== "string" || !idSchema.safeParse(id).success || !read) {
    return { state: "failed" };
  }
  try {
    return { state: "found", name: (await read(id)) ?? "" };
  } catch (e) {
    return {
      state:
        (e as CapabilityErrorDto).code === "not_found" ? "missing" : "failed",
    };
  }
}

/** The card of one proposal of this user: the row, and the record's name from the database. */
export async function loadCard(id: string): Promise<LoadReply> {
  if (!idSchema.safeParse(id).success) {
    return { ok: false, error: { code: "not_found" } };
  }
  const r = await runAction("get_proposal", { id });
  if (!r.ok) return { ok: false, error: errorView(r.error) };
  const v = r.data;
  const def = registry.get(v.capability);
  const entity = def?.entity ?? v.capability;
  const input =
    v.input && typeof v.input === "object"
      ? (v.input as Record<string, unknown>)
      : {};
  const flat = Object.values(input).every(isPrim);
  return {
    ok: true,
    card: {
      id: v.id,
      revision: v.revision,
      status: v.status,
      entity,
      operation: def?.operation ?? "act",
      record: await recordOf(entity, input),
      diff: v.diff,
      fields: flat ? (input as Record<string, Prim>) : null,
      edited: v.edited,
      note: v.note,
      failed: v.error !== null,
    },
  };
}
