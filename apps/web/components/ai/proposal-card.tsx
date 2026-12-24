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
  type Ctx,
  type DateFormat,
} from "./proposal-fields";
import type { CardModel, ErrorView, ProposalApi } from "./proposal-model";
import { useProposal, type ProposalView } from "./use-proposal";

const serverApi: ProposalApi = {
  load: getProposalCard,
  approve: approveProposal,
  edit: editProposalFields,
  reject: rejectProposalCard,
};

const APPROVE_DELAY_MS = 1000;
const FRAME = "rounded-2xl bg-surface-container-high px-4 py-3";

/** Approve stays off for a moment after new content shows, so a double click cannot approve unseen values. */
function useArmed(key: string) {
  const [armedFor, setArmedFor] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setArmedFor(key), APPROVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return armedFor === key;
}

/** The text of an error; the English message never reaches the screen. */
function Alert({ error }: { error: ErrorView }) {
  const t = useTranslations("ai.proposal.errors");
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), [error]);
  const known = /^\w+$/.test(error.code) && t.has(error.code);
  const key =
    error.reason === "demo" ? "demo" : known ? error.code : "internal";
  return (
    <p
      ref={ref}
      tabIndex={-1}
      role="alert"
      className="mt-2 text-sm text-tertiary outline-none"
    >
      {t(key as "internal")}
    </p>
  );
}

/** The live region. After an action focus lands here (or on the alert), never on Approve. */
function Status({
  text,
  focusKey,
  quiet,
}: {
  text: string;
  focusKey: unknown;
  quiet: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (!first.current && !quiet) ref.current?.focus();
    first.current = false;
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="status"
      aria-live="polite"
      className="mt-2 text-sm font-medium text-on-surface outline-none"
    >
      {text}
    </div>
  );
}

type Ready = Extract<ProposalView, { phase: "ready" }>;

function Actions({
  p,
  v,
  armed,
}: {
  p: ReturnType<typeof useProposal>;
  v: Ready;
  armed: boolean;
}) {
  const t = useTranslations("ai.proposal");
  const waitId = useId();
  const { fields, tooLarge, record } = v.card;
  const canEdit =
    !tooLarge &&
    fields !== null &&
    Object.keys(fields).some(
      (k) => k !== "id" && typeof fields[k] !== "boolean",
    );
  const blocked = tooLarge || record.state === "failed";
  return (
    <div className="mt-4 flex flex-wrap gap-3">
      {canEdit && (
        <Btn k="edit" disabled={p.busy} onClick={() => p.setMode("edit")} />
      )}
      <Btn k="reject" disabled={p.busy} onClick={() => p.setMode("reject")} />
      <Btn
        k="approve"
        variant="default"
        disabled={p.busy || !armed || blocked}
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
  );
}

function Header({
  c,
  titleId,
  ctx,
}: {
  c: CardModel;
  titleId: string;
  ctx: Ctx;
}) {
  const t = useTranslations("ai.proposal");
  const known = /^\w+$/.test(c.entity) && t.has(`entities.${c.entity}`);
  const entity = t(`entities.${known ? (c.entity as "contact") : "other"}`);
  const op =
    c.operation === "create" || c.operation === "update"
      ? c.operation
      : "other";
  return (
    <>
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-warning">
        {t("label")}
      </p>
      <p id={titleId} className="mt-2 text-sm font-medium text-on-surface">
        {t(`title.${op}`, { entity })}
      </p>
      {c.record.state === "found" && (
        <p className="mt-1 text-sm text-on-surface-variant">
          {t("record")}{" "}
          {c.record.name ? (
            <ProposalValue field="recordName" value={c.record.name} ctx={ctx} />
          ) : (
            <em>{t("unnamed")}</em>
          )}
        </p>
      )}
      {c.record.state === "failed" && (
        <p className="mt-1 text-sm text-tertiary">{t("recordFailed")}</p>
      )}
    </>
  );
}

function Body({
  p,
  v,
  ctx,
}: {
  p: ReturnType<typeof useProposal>;
  v: Ready;
  ctx: Ctx;
}) {
  const t = useTranslations("ai.proposal");
  const titleId = useId();
  const armed = useArmed(`${v.card.id}:${v.card.revision}`);
  const { card: c, mode } = v;
  const state = v.applied ?? c.status;
  const open = state === "pending";
  const message = open
    ? (v.notice && t(`notice.${v.notice}`)) ||
      (c.failed ? t("notice.lastFailed") : "")
    : t(`state.${state as "done"}`) +
      (state === "done" && c.failed ? ` ${t("state.followUp")}` : "");
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={`${FRAME} ${open ? "border border-warning/30" : ""}`}
    >
      <Header c={c} titleId={titleId} ctx={ctx} />
      <Status
        text={message}
        focusKey={v}
        quiet={mode !== "view" || Boolean(v.error)}
      />
      {v.error && <Alert error={v.error} />}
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
      {open && mode === "view" && <Actions p={p} v={v} armed={armed} />}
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
  const numberFormat = useNumberFormat();
  const p = useProposal(proposalId, api, initial);
  const v = p.view;
  if (v.phase === "loading") {
    return (
      <p role="status" className="text-sm text-on-surface-variant">
        {t("loading")}
      </p>
    );
  }
  if (v.phase === "error") {
    return (
      <div role="group" aria-label={t("label")} className={FRAME}>
        <Alert error={v.error} />
        {v.error.code !== "not_found" && (
          <Btn k="retry" className="mt-3" onClick={p.retry} />
        )}
      </div>
    );
  }
  return <Body p={p} v={v} ctx={{ numberFormat, dateFormat }} />;
}
