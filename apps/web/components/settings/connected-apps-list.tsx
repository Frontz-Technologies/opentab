"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

interface Props {
  apps: {
    clientId: string;
    name: string;
    detail: string;
    /** What the app may do: "Read only" or "May suggest changes". */
    permission: string;
  }[];
  labels: {
    empty: string;
    disconnect: string;
    disconnecting: string;
    error: string;
    /** How to change the permission; shown once when set. */
    changeHint?: string;
  };
  onDisconnect: (input: { clientId: string }) => Promise<{ ok: boolean }>;
}

/** Plain-text list of connected apps with a Disconnect button on each. */
export function ConnectedAppsList({ apps, labels, onDisconnect }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (apps.length === 0) {
    return <p className="text-sm text-on-surface-variant">{labels.empty}</p>;
  }

  function disconnect(clientId: string) {
    setBusy(clientId);
    startTransition(async () => {
      let ok = false;
      try {
        ok = (await onDisconnect({ clientId })).ok;
      } catch {
        ok = false;
      }
      setError(ok ? null : labels.error);
      setBusy(null);
      if (ok) router.refresh();
    });
  }

  return (
    <div>
      <ul className="space-y-3">
        {apps.map((app) => (
          <li
            key={app.clientId}
            className="flex items-center gap-4 p-5 rounded-xl bg-surface-container"
          >
            <div className="flex-1 min-w-0">
              <p className="font-label text-sm font-semibold text-on-surface truncate">
                {app.name}
              </p>
              <p className="text-xs text-on-surface-variant break-words">
                {app.detail}
              </p>
              <p
                data-testid="connected-app-permission"
                className="text-xs font-semibold text-on-surface"
              >
                {app.permission}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => disconnect(app.clientId)}
            >
              {busy === app.clientId ? labels.disconnecting : labels.disconnect}
            </Button>
          </li>
        ))}
      </ul>
      {labels.changeHint && (
        <p className="text-xs text-on-surface-variant mt-3">
          {labels.changeHint}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-error mt-2">
          {error}
        </p>
      )}
    </div>
  );
}
