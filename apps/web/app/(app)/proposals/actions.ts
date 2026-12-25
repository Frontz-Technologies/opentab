"use server";

import { z } from "zod";
import {
  contextForWeb,
  editProposal,
  runAction,
  runProposal,
} from "@/lib/capabilities";
import type { Reply } from "@/components/ai/proposal-model";
import { errorView, invalid, loadCard, replyOf } from "./card-data";

const id = z.uuid();
const revision = z.number().int().min(0);
// A text is as long as the proposal service allows (32 KB in all); it checks.
const value = z.union([z.string(), z.number().finite(), z.boolean(), z.null()]);
const fields = z
  .record(z.string().max(64), value)
  .refine((o) => Object.keys(o).length <= 40);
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
  return replyOf(await runProposal(await contextForWeb(), p.data));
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
  return replyOf(await editProposal(await contextForWeb(), p.data));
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
