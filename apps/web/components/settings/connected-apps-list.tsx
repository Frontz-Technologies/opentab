"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

interface Props {
  apps: { clientId: string; name: string; host: string; grantedAt: string }[];
  labels: {
    empty: string;
    since: string;
    disconnect: string;
    disconnecting: string;
    error: string;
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
      const result = await onDisconnect({ clientId });
      setError(result.ok ? null : labels.error);
      setBusy(null);
      if (result.ok) router.refresh();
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
              <p className="text-xs text-on-surface-variant truncate">
                {app.host} - {labels.since} {app.grantedAt}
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
      {error && (
        <p role="alert" className="text-sm text-error mt-2">
          {error}
        </p>
      )}
    </div>
  );
}
