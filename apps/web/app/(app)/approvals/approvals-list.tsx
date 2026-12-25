"use client";

import { useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { ProposalCard } from "@/components/ai/proposal-card";
import type { CardModel } from "@/components/ai/proposal-model";
import type { DateFormat } from "@/components/ai/proposal-fields";
import type { ProposalApi } from "@/components/ai/use-proposal";
import { Button } from "@/components/ui/button";
import type { AppGroup } from "./groups";

interface Props {
  groups: AppGroup[];
  /** A suggestion asked for by `?id=` that is not open: its card, or null when there is none. Undefined: none asked for. */
  requested?: CardModel | null;
  dateFormat: DateFormat;
  onDisconnect: (input: { clientId: string }) => Promise<{ ok: boolean }>;
  /** Tests only; the cards call the server actions by default. */
  api?: ProposalApi;
}

/**
 * The open suggestions, one block per app. A card that was decided stays where
 * it is until the page loads again, so no Approve button moves under a finger.
 */
export function ApprovalsList({
  groups: groupsNow,
  requested: requestedNow,
  dateFormat,
  onDisconnect,
  api,
}: Props) {
  const t = useTranslations("approvals");
  // Next sends the page again after an approve or a disconnect: the first
  // answer stays, so nothing moves under a finger. A new visit starts again.
  const [{ groups, requested }] = useState({
    groups: groupsNow,
    requested: requestedNow,
  });
  if (requested === undefined && groups.length === 0) {
    return <p className="text-sm text-on-surface-variant">{t("empty")}</p>;
  }
  return (
    <div className="space-y-6">
      {requested === null && (
        <p role="status" className="text-sm text-on-surface-variant">
          {t("notFound")}
        </p>
      )}
      {requested && (
        <ProposalCard
          proposalId={requested.id}
          initial={requested}
          dateFormat={dateFormat}
          api={api}
        />
      )}
      {groups.map((g) => (
        <AppBlock
          key={g.clientId}
          group={g}
          dateFormat={dateFormat}
          onDisconnect={onDisconnect}
          api={api}
        />
      ))}
    </div>
  );
}

function AppBlock({
  group,
  dateFormat,
  onDisconnect,
  api,
}: Pick<Props, "dateFormat" | "onDisconnect" | "api"> & { group: AppGroup }) {
  const t = useTranslations("approvals");
  const [state, setState] = useState<"idle" | "gone" | "error">("idle");
  const [busy, start] = useTransition();
  const hostId = useId();
  const gone = state === "gone";

  function disconnect() {
    start(async () => {
      let ok = false;
      try {
        ok = (await onDisconnect({ clientId: group.clientId })).ok;
      } catch {
        ok = false;
      }
      setState(ok ? "gone" : "error");
    });
  }

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 text-sm">
          {group.host && (
            <p id={hostId} className="font-semibold text-on-surface break-all">
              {group.host}
              {!group.hostVerified && ` (${t("unverified")})`}
            </p>
          )}
          {group.name && (
            <p className="text-on-surface-variant break-words">{group.name}</p>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          aria-describedby={group.host ? hostId : undefined}
          disabled={busy || gone}
          onClick={disconnect}
        >
          {busy ? t("disconnecting") : t("disconnect")}
        </Button>
      </div>
      {gone && (
        <p role="status" className="text-sm text-on-surface">
          {t("disconnected")}
        </p>
      )}
      {state === "error" && (
        <p role="alert" className="text-sm text-error">
          {t("disconnectError")}
        </p>
      )}
      {/* Inert, not removed: the cards below keep their place. */}
      <div className="space-y-3" inert={gone}>
        {group.cards.map((c) => (
          <ProposalCard
            key={c.id}
            proposalId={c.id}
            initial={c}
            dateFormat={dateFormat}
            api={api}
          />
        ))}
      </div>
    </section>
  );
}
