"use server";

import { z } from "zod";
import { editProposal, runProposal } from "@/lib/capabilities";
import { contextForWeb, runAction } from "@/lib/web-context";
import type { Prim, Reply } from "@/components/ai/proposal-model";
import {
  entityOfProposal,
  errorView,
  invalid,
  loadCard,
  replyOf,
} from "./card-data";
import { withFields } from "./flat-input";

const id = z.uuid();
const revision = z.number().int().min(0);
// A text is as long as the proposal service allows (32 KB in all); it checks.
const value = z.union([z.string(), z.number().finite(), z.boolean(), z.null()]);
// One field per value of the input: a record of 50 lines has a few hundred.
const fields = z
  .record(z.string().max(64), value)
  .refine((o) => Object.keys(o).length <= 500);
const bad = { ok: false, error: invalid } as const;

export async function getProposalCard(raw: string) {
  return loadCard(raw);
}

export async function approveProposal(
  raw: string,
  rev: number,
): Promise<Reply> {
  const p = z.object({ id, revision }).safeParse({ id: raw, revision: rev });
  if (!p.success) return bad;
  return answer(p.data.id, await runProposal(await contextForWeb(), p.data));
}

/** A refusal is worded for the kind of record, so that kind is read then. */
async function answer(
  id: string,
  outcome: Parameters<typeof replyOf>[0],
): Promise<Reply> {
  const entity =
    outcome.status === "failed" ? await entityOfProposal(id) : undefined;
  return replyOf(outcome, entity);
}

export async function editProposalFields(
  raw: string,
  rev: number,
  input: unknown,
): Promise<Reply> {
  const p = z
    .object({ id, revision, input: fields })
    .safeParse({ id: raw, revision: rev, input });
  if (!p.success) return bad;
  const edited = await editedInput(p.data.id, p.data.input);
  if (!edited.ok) return edited;
  return answer(
    p.data.id,
    await editProposal(await contextForWeb(), {
      ...p.data,
      input: edited.input,
    }),
  );
}

/** The fields of a record with lines are paths into the proposal as stored. */
async function editedInput(
  id: string,
  fields: Record<string, Prim>,
): Promise<
  { ok: true; input: Record<string, unknown> } | Extract<Reply, { ok: false }>
> {
  if (!Object.keys(fields).some((k) => k.includes("."))) {
    return { ok: true, input: fields };
  }
  const r = await runAction("get_proposal", { id });
  if (!r.ok) return { ok: false, error: errorView(r.error) };
  const input = withFields((r.data.input ?? {}) as object, fields);
  return input ? { ok: true, input } : bad;
}

export async function rejectProposalCard(
  raw: string,
  note: string,
): Promise<Reply> {
  const p = z
    .object({ id, note: z.string().max(500) })
    .safeParse({ id: raw, note });
  if (!p.success) return bad;
  const r = await runAction("reject_proposal", p.data);
  if (r.ok) return { ok: true, result: "rejected" };
  return r.error.code === "conflict"
    ? { ok: true, result: "reload" }
    : { ok: false, error: errorView(r.error) };
}
