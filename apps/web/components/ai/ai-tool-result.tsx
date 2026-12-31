"use client";

import { AI_CONTACT_GONE_TEXT, AI_INPUT_REFUSED_TEXT } from "@/lib/ai-shared";
import { UNKNOWN_OUTCOME_TEXT } from "@/lib/ai-unknown-outcome";
import { getToolName, type DynamicToolUIPart, type ToolUIPart } from "ai";
import { useTranslations } from "next-intl";
import { AiConfirmation } from "@/components/ai/ai-confirmation";
import { ProposalCard } from "@/components/ai/proposal-card";
import { ToolResultCard } from "@/components/ai/tool-results";
import { callKey, failureCode } from "@/components/ai/tool-call-key";

type AiToolResultProps = {
  part: ToolUIPart | DynamicToolUIPart;
  disabled: boolean;
  onRespond: (approvalId: string, approved: boolean) => void;
};

function formatToolName(toolName: string) {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

/** The stored proposal a finished call points to, if it made one. */
function proposalOf(part: AiToolResultProps["part"]): string | null {
  if (part.state !== "output-available") return null;
  const id = (part.output as { proposalId?: unknown } | null)?.proposalId;
  return typeof id === "string" ? id : null;
}

/**
 * What a finished or failed call shows. A failed or read-only lookup shows no
 * tool name and none of its output: the answer text carries the figures, and
 * error text stays off the screen. Two errors are not failures: a call whose
 * outcome is unknown, and one whose contact was deleted before the user
 * approved, where saying so is the whole answer. A shared tool reports its
 * failure as a result (`failure`): it is a failure here too.
 */
function describeOutcome(
  part: AiToolResultProps["part"],
  isWriteTool: boolean,
  failure: string | null,
): {
  body:
    | "denied"
    | "contactGone"
    | "unknownOutcome"
    | "failed"
    | "created"
    | "resultLoaded"
    | null;
  stateKey: string;
  showName: boolean;
} {
  const failed = part.state === "output-error" || failure !== null;
  const errorText = part.state === "output-error" ? part.errorText : undefined;
  const unknown = failed && errorText === UNKNOWN_OUTCOME_TEXT;
  const gone = failed && errorText === AI_CONTACT_GONE_TEXT;
  const body =
    part.state === "output-denied"
      ? "denied"
      : gone
        ? "contactGone"
        : failed
          ? unknown
            ? "unknownOutcome"
            : "failed"
          : part.state === "output-available"
            ? isWriteTool
              ? "created"
              : "resultLoaded"
            : null;
  return {
    body,
    stateKey: unknown
      ? "unknown-outcome"
      : gone
        ? "refused"
        : failed
          ? "output-error"
          : part.state,
    showName: isWriteTool && (!failed || unknown || gone),
  };
}

export function AiToolResult({ part, disabled, onRespond }: AiToolResultProps) {
  const t = useTranslations("ai.tool");
  const toolName = getToolName(part);
  const key = callKey(toolName, part.input);
  const failure =
    part.state === "output-available" ? failureCode(part.output) : null;

  if (part.state === "approval-requested") {
    return (
      <AiConfirmation
        toolName={toolName}
        input={part.input}
        disabled={disabled}
        onRespond={(approved) => onRespond(part.approval.id, approved)}
      />
    );
  }

  // The model was told why the input was refused and tries again: no failure to show.
  if (part.state === "output-error" && part.errorText === AI_INPUT_REFUSED_TEXT)
    return null;
  if (failure === "invalid_input") return null;

  const proposalId = proposalOf(part);
  // ISO dates: the chat does not know the organisation's date order.
  if (proposalId) {
    return <ProposalCard proposalId={proposalId} dateFormat="YYYY-MM-DD" />;
  }

  const isWriteTool =
    toolName === "bookExpense" || toolName === "createDraftInvoice";
  const outcome = describeOutcome(part, isWriteTool, failure);
  const { body, stateKey } = outcome;
  // A read shows its name only when it worked and the name is known; a
  // failure stays unnamed.
  const showName =
    outcome.showName ||
    (!isWriteTool &&
      part.state === "output-available" &&
      !failure &&
      t.has(`names.${key}`));

  const plain = (
    <div className="rounded-2xl border border-on-surface/10 bg-surface-container-high px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-on-surface/50">
          {t("label")}
        </p>
        <p className="text-xs text-on-surface/50">{t(`state.${stateKey}`)}</p>
      </div>
      {showName ? (
        <p className="mt-1 text-sm font-medium text-on-surface">
          {t.has(`names.${key}`) ? t(`names.${key}`) : formatToolName(toolName)}
        </p>
      ) : null}
      {body ? (
        <p className="mt-3 text-sm text-on-surface/80">{t(body)}</p>
      ) : null}
    </div>
  );

  if (part.state === "output-available" && !isWriteTool && !failure) {
    return (
      <ToolResultCard toolName={key} output={part.output} fallback={plain} />
    );
  }
  return plain;
}
