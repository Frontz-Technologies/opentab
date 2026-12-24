"use client";

import { AI_CONTACT_GONE_TEXT, AI_INPUT_REFUSED_TEXT } from "@/lib/ai-shared";
import { UNKNOWN_OUTCOME_TEXT } from "@/lib/ai-unknown-outcome";
import { getToolName, type DynamicToolUIPart, type ToolUIPart } from "ai";
import { useTranslations } from "next-intl";
import { AiConfirmation } from "@/components/ai/ai-confirmation";
import { ToolResultCard } from "@/components/ai/tool-results";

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

/**
 * What a finished or failed call shows. A failed or read-only lookup shows no
 * tool name and none of its output: the answer text carries the figures, and
 * error text stays off the screen. Two errors are not failures: a call whose
 * outcome is unknown, and one whose contact was deleted before the user
 * approved, where saying so is the whole answer.
 */
function describeOutcome(
  part: AiToolResultProps["part"],
  isWriteTool: boolean,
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
  const failed = part.state === "output-error";
  const unknown = failed && part.errorText === UNKNOWN_OUTCOME_TEXT;
  const gone = failed && part.errorText === AI_CONTACT_GONE_TEXT;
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
    stateKey: unknown ? "unknown-outcome" : gone ? "refused" : part.state,
    showName: isWriteTool && (!failed || unknown || gone),
  };
}

export function AiToolResult({ part, disabled, onRespond }: AiToolResultProps) {
  const t = useTranslations("ai.tool");
  const toolName = getToolName(part);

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

  const isWriteTool =
    toolName === "createDraftExpense" || toolName === "createDraftInvoice";
  const { body, stateKey, showName } = describeOutcome(part, isWriteTool);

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
          {t.has(`names.${toolName}`)
            ? t(`names.${toolName}`)
            : formatToolName(toolName)}
        </p>
      ) : null}
      {body ? (
        <p className="mt-3 text-sm text-on-surface/80">{t(body)}</p>
      ) : null}
    </div>
  );

  if (part.state === "output-available" && !isWriteTool) {
    return (
      <ToolResultCard
        toolName={toolName}
        output={part.output}
        fallback={plain}
      />
    );
  }
  return plain;
}
