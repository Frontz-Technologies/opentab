"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import {
  approveProposal,
  editProposalFields,
  getProposalCard,
  rejectProposalCard,
} from "@/app/(app)/proposals/actions";
import { ProposalEdit } from "./proposal-edit";
import { Btn, RejectForm } from "./proposal-reject";
import {
  FieldLabel,
  formattedDate,
  ProposalFields,
  ProposalValue,
  type Ctx,
  type DateFormat,
} from "./proposal-fields";
import type { CardModel, ErrorView } from "./proposal-model";
import { ProposalPayment } from "./proposal-payment";
import {
  useProposal,
  type ProposalApi,
  type ProposalView,
} from "./use-proposal";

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
  // A count of changes, not the key itself: going back to an earlier key must wait again too.
  const [s, setS] = useState({ key, gen: 0, armed: -1 });
  const gen = s.key === key ? s.gen : s.gen + 1;
  if (s.key !== key) setS({ ...s, key, gen });
  useEffect(() => {
    const timer = setTimeout(
      () => setS((x) => ({ ...x, armed: gen })),
      APPROVE_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [gen]);
  return s.key === key && s.armed === gen;
}

/** The text of an error; the English message never reaches the screen. */
function Alert({
  error,
  dateFormat,
}: {
  error: ErrorView;
  dateFormat: DateFormat;
}) {
  const t = useTranslations("ai.proposal.errors");
  const refused = useTranslations("saleErrors");
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), [error]);
  const known = /^\w+$/.test(error.code) && t.has(error.code);
  const key =
    error.reason === "demo" ? "demo" : known ? error.code : "internal";
  const why = error.refusal;
  const date = (on = "") => formattedDate(on, dateFormat) ?? on;
  return (
    <p
      ref={ref}
      tabIndex={-1}
      role="alert"
      className="mt-2 text-sm text-tertiary outline-none"
    >
      {why && refused.has(why.key as "generic")
        ? refused(why.key as "generic", {
            amount: why.amount ?? "",
            line: why.line ?? 0,
            start: date(why.start),
            end: date(why.end),
          })
        : t(key as "internal")}
      {error.field && (
        <>
          {" ("}
          <FieldLabel field={error.field} />
          {")"}
        </>
      )}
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
  const { tooLarge, record, diff, fields } = v.card;
  const canEdit =
    fields !== null &&
    Object.keys(fields).some(
      (k) => k !== "id" && typeof fields[k] !== "boolean",
    );
  const noChange = Object.keys(diff).length === 0;
  const blocked =
    tooLarge ||
    noChange ||
    record.state === "failed" ||
    record.state === "unread";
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
  open,
}: {
  c: CardModel;
  titleId: string;
  ctx: Ctx;
  open: boolean;
}) {
  const t = useTranslations("ai.proposal");
  const titleKey = `title.${c.operation}.${c.entity}`;
  const title =
    /^\w+$/.test(c.entity) && /^\w+$/.test(c.operation) && t.has(titleKey)
      ? titleKey
      : "title.other";
  return (
    <>
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-warning">
        {t("label")}
      </p>
      <p className="mt-1 text-xs text-on-surface-variant">
        {c.source.kind === "assistant" ? (
          t("source.assistant")
        ) : c.source.host || c.source.name ? (
          <>
            {t("source.app")}{" "}
            {c.source.host && (
              <ProposalValue field="appHost" value={c.source.host} ctx={ctx} />
            )}
            {c.source.host &&
              !c.source.verified &&
              ` (${t("source.unverified")})`}
            {c.source.name && (
              <>
                {c.source.host && ` ${t("source.calls")} `}
                <ProposalValue
                  field="appName"
                  value={c.source.name}
                  ctx={ctx}
                />
              </>
            )}
          </>
        ) : (
          t("source.unnamed")
        )}
      </p>
      <p id={titleId} className="mt-2 text-sm font-medium text-on-surface">
        {t(title as "title.other")}
      </p>
      {c.record.state === "found" && (
        <p className="mt-1 text-sm text-on-surface-variant">
          {t("record")}{" "}
          {c.record.name ? (
            <Link href={c.record.href ?? ""} className="underline">
              <ProposalValue
                field="recordName"
                value={c.record.name}
                ctx={ctx}
              />
            </Link>
          ) : (
            <em>{t("unnamed")}</em>
          )}
        </p>
      )}
      {(c.record.state === "unread" || c.record.state === "failed") && (
        <p className="mt-1 text-sm text-tertiary">
          {t(
            `${c.record.state === "unread" ? "recordUnread" : "recordFailed"}${open ? "Open" : ""}`,
          )}
        </p>
      )}
    </>
  );
}

type T = ReturnType<typeof useTranslations<"ai.proposal">>;

/** The one line of the live region: what was decided, or what to know about an open change. */
function messageOf(t: T, v: Ready, state: string) {
  const { card: c } = v;
  if (state === "pending")
    return (
      (v.notice && t(`notice.${v.notice}`)) ||
      (c.failed ? t("notice.lastFailed") : "")
    );
  const app = c.source.kind === "app";
  const key = state === "withdrawn" && app ? "withdrawnApp" : state;
  return (
    t(`state.${key as "done"}`) +
    (state === "done" && c.failed ? ` ${t("state.followUp")}` : "")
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
  const { card: c, mode } = v;
  const state = v.applied ?? c.status;
  const open = state === "pending";
  const message = p.slow ? t("working") : messageOf(t, v, state);
  // Anything that can move Approve (the form closing, an error, a new line above) starts the pause again.
  const armed = useArmed(
    `${v.card.id}:${v.card.revision}:${mode}:${v.error?.code ?? ""}:${message}`,
  );
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={`${FRAME} ${open ? "border border-warning/30" : ""}`}
    >
      <Header c={c} titleId={titleId} ctx={ctx} open={open} />
      <Status
        text={message}
        focusKey={v}
        quiet={mode !== "view" || Boolean(v.error)}
      />
      {v.error && <Alert error={v.error} dateFormat={ctx.dateFormat} />}
      {mode === "edit" && c.fields ? (
        <ProposalEdit
          fields={c.fields}
          before={Object.fromEntries(
            Object.entries(c.diff).map(([k, d]) => [k, d.before]),
          )}
          busy={p.busy}
          onSave={(i) => void p.saveEdit(i)}
          onCancel={() => {
            p.setMode("view");
          }}
        />
      ) : c.tooLarge ? (
        <p className="mt-3 text-sm text-tertiary">
          {t(open ? "tooLargeOpen" : "tooLarge")}
        </p>
      ) : (
        <>
          <ProposalPayment card={c} ctx={ctx} />
          <ProposalFields diff={c.diff} ctx={ctx} decided={!open} />
        </>
      )}
      {state === "rejected" && c.note && (
        <p className="mt-3 text-sm text-on-surface-variant">
          {t("yourNote")}{" "}
          <ProposalValue field="note" value={c.note} ctx={ctx} />
        </p>
      )}
      {open && mode === "reject" && (
        <RejectForm
          app={c.source.kind === "app"}
          busy={p.busy}
          onReject={(n) => void p.reject(n)}
          onCancel={() => p.setMode("view")}
        />
      )}
      {open && mode === "view" && <Actions p={p} v={v} armed={armed} />}
    </div>
  );
}

function Card({
  proposalId,
  initial,
  api = serverApi,
  dateFormat = "DD/MM/YYYY",
}: ProposalCardProps) {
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
        <Alert error={v.error} dateFormat={dateFormat} />
        {v.error.code !== "not_found" && (
          <Btn k="retry" className="mt-3" onClick={p.retry} />
        )}
      </div>
    );
  }
  return <Body p={p} v={v} ctx={{ numberFormat, dateFormat }} />;
}

type ProposalCardProps = {
  proposalId: string;
  initial?: CardModel;
  api?: ProposalApi;
  dateFormat?: DateFormat;
};

/**
 * One proposed change: what will change, old and new, and the way to
 * reject or approve it. It reads the stored proposal by id and never the
 * chat, so any page can show it.
 */
export function ProposalCard(props: ProposalCardProps) {
  // Keyed by id: a card shown for another proposal starts with no state of the last.
  return <Card key={props.proposalId} {...props} />;
}
