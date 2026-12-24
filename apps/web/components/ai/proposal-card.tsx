"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import {
  approveProposal,
  editProposalFields,
  getProposalCard,
  rejectProposalCard,
} from "@/app/(app)/proposals/actions";
import { ProposalEdit } from "./proposal-edit";
import {
  ProposalFields,
  ProposalValue,
  showInvisible,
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
const KNOWN_ENTITIES = ["contact", "product"];
const ERROR_CODES = [
  "invalid_input",
  "forbidden",
  "not_found",
  "conflict",
  "invalid_state",
  "unavailable",
  "idempotency_mismatch",
  "dry_run_unsupported",
  "output_too_large",
  "external_failed",
  "internal",
];

function useErrorText() {
  const t = useTranslations("ai.proposal.errors");
  return (e: ErrorView) =>
    e.reason === "demo"
      ? t("demo")
      : t(ERROR_CODES.includes(e.code) ? (e.code as "internal") : "internal");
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
  const noteId = useId();
  const p = useProposal(proposalId, api, initial);
  const [note, setNote] = useState("");
  const status = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const noteBox = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(false);
  const waitId = useId();

  const v = p.view;
  const ready = v.phase === "ready" ? v : null;
  // Approve stays off for one second after new content shows, so a double
  // click cannot approve values the user has not seen.
  const contentKey = ready ? `${ready.card.id}:${ready.card.revision}` : "";
  const [armedFor, setArmedFor] = useState("");
  useEffect(() => {
    if (!contentKey) return;
    const timer = setTimeout(() => setArmedFor(contentKey), APPROVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [contentKey]);
  const armed = armedFor === contentKey;
  const shownError = v.phase === "error" ? v.error : ready?.error;
  const stamp = `${v.phase}|${ready?.mode}|${ready?.card.status}|${ready?.card.revision}|${ready?.applied}|${ready?.notice}|${shownError?.code}`;

  // After every action focus moves to what happened, never to Approve.
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (ready?.mode === "reject") noteBox.current?.focus();
    else if (ready?.mode === "edit") return;
    else if (shownError) alert.current?.focus();
    else status.current?.focus();
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  if (v.phase === "loading") {
    return (
      <p role="status" className="text-sm text-on-surface-variant">
        {t("loading")}
      </p>
    );
  }
  const frame = "rounded-2xl bg-surface-container-high px-4 py-3";
  if (v.phase === "error") {
    return (
      <div role="group" aria-label={t("label")} className={frame}>
        <p
          ref={alert}
          tabIndex={-1}
          role="alert"
          className="text-sm text-tertiary"
        >
          {errorText(v.error)}
        </p>
        {v.error.code === "not_found" ? null : (
          <Button
            type="button"
            variant="outline"
            className="mt-3"
            onClick={p.retry}
          >
            {t("retry")}
          </Button>
        )}
      </div>
    );
  }

  const { card, mode, applied, notice } = v;
  const state = applied ?? card.status;
  const open = state === "pending";
  const canEdit =
    card.fields !== null && Object.keys(card.fields).some((k) => k !== "id");
  const ctx = { numberFormat, dateFormat };
  const entity = KNOWN_ENTITIES.includes(card.entity)
    ? t(`entities.${card.entity as "contact"}`)
    : card.entity;
  const title =
    card.operation === "create"
      ? t("title.create", { entity })
      : card.operation === "update"
        ? t("title.update", { entity })
        : t("title.other", { entity });
  const nameOk = card.record.state === "none" || card.record.state === "found";

  const message = !open
    ? t(`state.${state as "done"}`)
    : notice
      ? t(`notice.${notice}`)
      : card.failed
        ? t("notice.lastFailed")
        : "";
  const followUp = state === "done" && card.failed;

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
        {title}
      </p>
      {card.record.state === "found" ? (
        <p className="mt-1 text-sm text-on-surface-variant">
          {t("record")}{" "}
          {card.record.name ? (
            <ProposalValue
              field="recordName"
              value={card.record.name}
              ctx={ctx}
            />
          ) : (
            <em>{t("unnamed")}</em>
          )}
        </p>
      ) : null}
      {card.record.state === "missing" || card.record.state === "failed" ? (
        <p className="mt-1 text-sm text-tertiary">
          {t(`recordState.${card.record.state}`)}
        </p>
      ) : null}
      <div
        ref={status}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className="mt-2 text-sm font-medium text-on-surface outline-none"
      >
        {message}
        {followUp ? ` ${t("state.followUp")}` : ""}
        {state === "rejected" && card.note ? (
          <span className="mt-1 block font-normal text-on-surface-variant">
            {t("noteLabel")}{" "}
            <bdi>
              {"“"}
              {showInvisible(card.note)}
              {"”"}
            </bdi>
          </span>
        ) : null}
      </div>
      {shownError ? (
        <p
          ref={alert}
          tabIndex={-1}
          role="alert"
          className="mt-2 text-sm text-tertiary outline-none"
        >
          {errorText(shownError)}
        </p>
      ) : null}
      {mode === "edit" && card.fields ? (
        <ProposalEdit
          fields={card.fields}
          numberFormat={numberFormat}
          busy={p.busy}
          onSave={(input) => void p.saveEdit(input)}
          onCancel={() => p.setMode("view")}
        />
      ) : (
        <ProposalFields diff={card.diff} edited={card.edited} ctx={ctx} />
      )}
      {open && mode === "reject" ? (
        <div className="mt-3 space-y-2">
          <label
            htmlFor={noteId}
            className="text-sm font-medium text-on-surface"
          >
            {t("noteField")}
          </label>
          <Textarea
            id={noteId}
            ref={noteBox}
            dir="auto"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <p className="text-xs text-on-surface-variant">{t("noteHint")}</p>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={p.busy}
              onClick={() => void p.reject(note.trim())}
            >
              {t("confirmReject")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={p.busy}
              onClick={() => p.setMode("view")}
            >
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      {open && mode === "view" ? (
        <div className="mt-4 flex flex-wrap gap-3">
          {canEdit ? (
            <Button
              type="button"
              variant="outline"
              disabled={p.busy}
              onClick={() => p.setMode("edit")}
            >
              {t("edit")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            disabled={p.busy}
            onClick={() => p.setMode("reject")}
          >
            {t("reject")}
          </Button>
          <Button
            type="button"
            disabled={p.busy || !nameOk || !armed}
            aria-describedby={armed ? undefined : waitId}
            onKeyDown={(e) => e.repeat && e.preventDefault()}
            onClick={() => void p.approve()}
          >
            {t("approve")}
          </Button>
          {armed ? null : (
            <span id={waitId} className="sr-only">
              {t("waiting")}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
