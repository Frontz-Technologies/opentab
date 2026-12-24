"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import {
  approveProposal,
  editProposalFields,
  getProposalCard,
  rejectProposalCard,
} from "@/app/(app)/proposals/actions";
import { ProposalEdit, RejectForm } from "./proposal-edit";
import {
  ProposalFields,
  ProposalValue,
  showInvisible,
  type DateFormat,
} from "./proposal-fields";
import type { CardModel, ErrorView, ProposalApi } from "./proposal-model";
import { useProposal, type Mode } from "./use-proposal";

const serverApi: ProposalApi = {
  load: getProposalCard,
  approve: approveProposal,
  edit: editProposalFields,
  reject: rejectProposalCard,
};

const APPROVE_DELAY_MS = 1000;
const ENTITIES = ["contact", "product"];
const ERRORS = [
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

/** The text of an error code; the English message never reaches the screen. */
function useErrorText() {
  const t = useTranslations("ai.proposal.errors");
  return (e: ErrorView) =>
    e.reason === "demo"
      ? t("demo")
      : t(ERRORS.includes(e.code) ? (e.code as "internal") : "internal");
}

/** Approve stays off for a moment after new content shows, so a double click cannot approve unseen values. */
function useArmed(key: string) {
  const [armedFor, setArmedFor] = useState("");
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setArmedFor(key), APPROVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return armedFor === key;
}

/** Moves focus to what just happened, never to Approve. Not on first render. */
function useFocusAfter(
  stamp: string,
  mode: Mode | undefined,
  hasError: boolean,
) {
  const status = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
    } else if (mode === "view" || mode === undefined) {
      (hasError ? alert : status).current?.focus();
    }
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  return { status, alert };
}

function useStateText(card: CardModel, state: string, notice?: string) {
  const t = useTranslations("ai.proposal");
  if (state !== "pending") {
    const done =
      state === "done" && card.failed ? ` ${t("state.followUp")}` : "";
    return t(`state.${state as "done"}`) + done;
  }
  if (notice) return t(`notice.${notice as "saved"}`);
  return card.failed ? t("notice.lastFailed") : "";
}

function Frame({
  label,
  open,
  children,
}: {
  label?: string;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      role="group"
      aria-labelledby={label}
      className={`rounded-2xl bg-surface-container-high px-4 py-3 ${open ? "border border-warning/30" : ""}`}
    >
      {children}
    </div>
  );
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
  const stamp = [
    v.phase,
    ready?.mode,
    card?.status,
    card?.revision,
    ready?.applied,
    ready?.notice,
    error?.code,
  ].join("|");
  const focus = useFocusAfter(stamp, ready?.mode, Boolean(error));
  const message = useStateText(
    card ?? ({} as CardModel),
    ready?.applied ?? card?.status ?? "",
    ready?.notice,
  );

  if (v.phase === "loading") {
    return (
      <p role="status" className="text-sm text-on-surface-variant">
        {t("loading")}
      </p>
    );
  }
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
  if (v.phase === "error") {
    return (
      <Frame>
        {alert}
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
      </Frame>
    );
  }

  const { mode } = v;
  const open = (v.applied ?? v.card.status) === "pending";
  const ctx = { numberFormat, dateFormat };
  const entity = ENTITIES.includes(v.card.entity)
    ? t(`entities.${v.card.entity as "contact"}`)
    : v.card.entity;
  const op =
    v.card.operation === "create" || v.card.operation === "update"
      ? v.card.operation
      : "other";
  const rec = v.card.record;
  const canEdit =
    v.card.fields !== null &&
    Object.keys(v.card.fields).some((k) => k !== "id");

  return (
    <Frame label={titleId} open={open}>
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-warning">
        {t("label")}
      </p>
      <p id={titleId} className="mt-2 text-sm font-medium text-on-surface">
        {t(`title.${op}`, { entity })}
      </p>
      {rec.state === "found" ? (
        <p className="mt-1 text-sm text-on-surface-variant">
          {t("record")}{" "}
          {rec.name ? (
            <ProposalValue field="recordName" value={rec.name} ctx={ctx} />
          ) : (
            <em>{t("unnamed")}</em>
          )}
        </p>
      ) : null}
      {rec.state === "missing" || rec.state === "failed" ? (
        <p className="mt-1 text-sm text-tertiary">
          {t(`recordState.${rec.state}`)}
        </p>
      ) : null}
      <div
        ref={focus.status}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className="mt-2 text-sm font-medium text-on-surface outline-none"
      >
        {message}
        {v.card.status === "rejected" && v.card.note ? (
          <span className="mt-1 block font-normal text-on-surface-variant">
            {t("noteLabel")}{" "}
            <bdi>
              {"“"}
              {showInvisible(v.card.note)}
              {"”"}
            </bdi>
          </span>
        ) : null}
      </div>
      {alert}
      {mode === "edit" && v.card.fields ? (
        <ProposalEdit
          fields={v.card.fields}
          busy={p.busy}
          onSave={(i) => void p.saveEdit(i)}
          onCancel={() => p.setMode("view")}
        />
      ) : (
        <ProposalFields diff={v.card.diff} edited={v.card.edited} ctx={ctx} />
      )}
      {open && mode === "reject" ? (
        <RejectForm
          busy={p.busy}
          onReject={(n) => void p.reject(n)}
          onCancel={() => p.setMode("view")}
        />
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
            disabled={
              p.busy ||
              !armed ||
              rec.state === "missing" ||
              rec.state === "failed"
            }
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
    </Frame>
  );
}
