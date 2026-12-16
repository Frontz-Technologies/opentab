"use client";

import { useSyncExternalStore } from "react";
import { isSafeRedirect } from "@/lib/safe-redirect";

/**
 * Sign-in hand-off for an outside app's authorize request. The page address
 * carries the signed request (`sig`, `client_id`, ...) and the auth client
 * adds it to the sign-in call, so the server answers with the next step.
 */
export function useOAuthContinue() {
  const raw = useSyncExternalStore(
    () => () => {},
    () => window.location.search,
    () => "",
  );
  const search = new URLSearchParams(raw).has("sig") ? raw : "";

  return {
    /** Query string to keep when linking between login and register. */
    search,
    /**
     * The address the server asked for after sign-in, or null for an
     * ordinary sign-in. Only answers of the OAuth plugin carry one.
     */
    nextUrl(data: unknown): string | null {
      const d = data as { redirect?: boolean; url?: unknown } | null;
      if (d?.redirect !== true || typeof d.url !== "string") return null;
      // The server may answer with a path such as /consent?...
      try {
        const next = new URL(d.url, window.location.origin).href;
        return isSafeRedirect(next) ? next : null;
      } catch {
        return null;
      }
    },
  };
}
