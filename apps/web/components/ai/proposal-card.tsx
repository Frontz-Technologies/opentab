"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import {
  approveProposal,
  editProposalFields,
  getProposalCard,
  rejectProposalCard,
} from "@/app/(app)/proposals/actions";
import { Btn, ProposalEdit, RejectForm } from "./proposal-edit";
import {
  ProposalFields,
  ProposalValue,
  type DateFormat,
} from "./proposal-fields";
import type { CardModel, ErrorView, ProposalApi } from "./proposal-model";
import { useProposal } from "./use-proposal";

const serverApi: ProposalApi = {
  load: getProposalCard,
  approve: approveProposal,
  edit: editProposalFields,
  reject: rejectProposalCard,
};

const APPROVE_DELAY_MS = 1000;

/** A message key that exists as a plain word, else the fallback: a key with dots would walk the messages. */
function pick(
  t: { has: (k: string) => boolean },
  ns: string,
  key: string,
  fallback: string,
) {
  return /^\w+$/.test(key) && t.has(`${ns}.${key}`) ? key : fallback;
}

/** The text of an error; the English message never reaches the screen. */
function useErrorText() {
  const t = useTranslations("ai.proposal");
  return (e: ErrorView) =>
    e.reason === "demo"
      ? t("errors.demo")
      : t(`errors.${pick(t, "errors", e.code, "internal") as "internal"}`);
}

/** Approve stays off for a moment after new content shows, so a double click cannot approve unseen values. */
function useArmed(key: string) {
  const [armedFor, setArmedFor] = useState("");
  useEffect(() => {
    const timer = key
      ? setTimeout(() => setArmedFor(key), APPROVE_DELAY_MS)
      : undefined;
    return () => clearTimeout(timer);
  }, [key]);
  return armedFor === key;
}

/** After an action focus goes to what happened (the status or the error), never to Approve. Not on first render. */
function useFocusAfter(view: unknown, skip: boolean, hasError: boolean) {
  const status = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (!first.current && !skip) (hasError ? alert : status).current?.focus();
    first.current = false;
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  return { status, alert };
}

/**
 * One proposed change: what will change, old and new, and the way to edit,
 * reject or approve it. It reads the stored proposal by id and never the
 * chat, so any page can show it.
 */
export function ProposalCard({
  proposalId,
  initial,
  api = serverApi,
  dateFormat = "DD/MM/YYYY",
}: {
  proposalId: string;
  initial?: CardModel;
  api?: ProposalApi;
  dateFormat?: DateFormat;
}) {
  const t = useTranslations("ai.proposal");
  const errorText = useErrorText();
  const numberFormat = useNumberFormat();
  const titleId = useId();
  const waitId = useId();
  const p = useProposal(proposalId, api, initial);
  const v = p.view;
  const ready = v.phase === "ready" ? v : null;
  const card = ready?.card;
  const armed = useArmed(card ? `${card.id}:${card.revision}` : "");
  const error = v.phase === "error" ? v.error : ready?.error;
  const focus = useFocusAfter(
    v,
    ready !== null && ready.mode !== "view",
    Boolean(error),
  );

  if (v.phase === "loading")
    return (
      <p role="status" className="text-sm text-on-surface-variant">
        {t("loading")}
      </p>
    );
  const alert = error && (
    <p
      ref={focus.alert}
      tabIndex={-1}
      role="alert"
      className="mt-2 text-sm text-tertiary outline-none"
    >
      {errorText(error)}
    </p>
  );
  const frame = "rounded-2xl bg-surface-container-high px-4 py-3";
  if (v.phase === "error") {
    return (
      <div role="group" aria-label={t("label")} className={frame}>
        {alert}
        {v.error.code !== "not_found" && (
          <Btn k="retry" className="mt-3" onClick={p.retry} />
        )}
      </div>
    );
  }

  const { mode, notice } = v;
  const c = v.card;
  const state = v.applied ?? c.status;
  const open = state === "pending";
  const ctx = { numberFormat, dateFormat };
  const rec = c.record;
  const op =
    c.operation === "create" || c.operation === "update"
      ? c.operation
      : "other";
  const entity = pick(t, "entities", c.entity, "")
    ? t(`entities.${c.entity as "contact"}`)
    : c.entity;
  const message = open
    ? notice
      ? t(`notice.${notice}`)
      : c.failed
        ? t("notice.lastFailed")
        : ""
    : t(`state.${state as "done"}`) +
      (state === "done" && c.failed ? ` ${t("state.followUp")}` : "");
  const canEdit =
    c.fields !== null && Object.keys(c.fields).some((k) => k !== "id");

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={`${frame} ${open ? "border border-warning/30" : ""}`}
    >
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-warning">
        {t("label")}
      </p>
      <p id={titleId} className="mt-2 text-sm font-medium text-on-surface">
        {t(`title.${op}`, { entity })}
      </p>
      {rec.state === "found" && (
        <p className="mt-1 text-sm text-on-surface-variant">
          {t("record")}{" "}
          {rec.name ? (
            <ProposalValue field="recordName" value={rec.name} ctx={ctx} />
          ) : (
            <em>{t("unnamed")}</em>
          )}
        </p>
      )}
      {rec.state === "failed" && (
        <p className="mt-1 text-sm text-tertiary">{t("recordFailed")}</p>
      )}
      <div
        ref={focus.status}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className="mt-2 text-sm font-medium text-on-surface outline-none"
      >
        {message}
        {c.status === "rejected" && c.note && (
          <span className="mt-1 block font-normal text-on-surface-variant">
            {t("noteLabel")}{" "}
            <ProposalValue field="note" value={c.note} ctx={ctx} />
          </span>
        )}
      </div>
      {alert}
      {mode === "edit" && c.fields ? (
        <ProposalEdit
          fields={c.fields}
          busy={p.busy}
          onSave={(i) => void p.saveEdit(i)}
          onCancel={() => p.setMode("view")}
        />
      ) : c.tooLarge ? (
        <p className="mt-3 text-sm text-tertiary">{t("tooLarge")}</p>
      ) : (
        <ProposalFields diff={c.diff} ctx={ctx} />
      )}
      {open && mode === "reject" && (
        <RejectForm
          busy={p.busy}
          onReject={(n) => void p.reject(n)}
          onCancel={() => p.setMode("view")}
        />
      )}
      {open && mode === "view" && (
        <div className="mt-4 flex flex-wrap gap-3">
          {canEdit && !c.tooLarge && (
            <Btn k="edit" disabled={p.busy} onClick={() => p.setMode("edit")} />
          )}
          <Btn
            k="reject"
            disabled={p.busy}
            onClick={() => p.setMode("reject")}
          />
          <Btn
            k="approve"
            variant="default"
            disabled={p.busy || !armed || rec.state === "failed" || c.tooLarge}
            aria-describedby={armed ? undefined : waitId}
            onKeyDown={(e) => e.repeat && e.preventDefault()}
            onClick={() => void p.approve()}
          />
          {!armed && (
            <span id={waitId} className="sr-only">
              {t("waiting")}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
