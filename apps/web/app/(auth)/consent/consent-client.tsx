"use client";

import { authClient } from "@/lib/auth-client";
import { isSafeRedirect } from "@/lib/safe-redirect";
import { ConsentCard } from "./consent-card";

type Props = Omit<React.ComponentProps<typeof ConsentCard>, "onAnswer"> & {
  /** The scopes to grant whatever the box says: read, refresh tokens. */
  scopes: string[];
  /** The write scope when the app asked for it; sent only if the box is ticked. */
  writeScope?: string;
};

/**
 * Answers the signed authorize request. The OAuth client plugin sends the
 * signed oauth_query from this page's address, so the server knows which
 * request is answered; nothing from the page is trusted.
 */
export function ConsentClient({ scopes, writeScope, ...props }: Props) {
  async function onAnswer(
    accept: boolean,
    suggest: boolean,
  ): Promise<string | null> {
    // Always the full list: a missing field would grant all that was asked.
    const granted = suggest && writeScope ? [...scopes, writeScope] : scopes;
    const result = await authClient.oauth2.consent({
      accept,
      scope: granted.join(" "),
    });
    if (result.error) return null;
    const url = (result.data as { url?: string } | null)?.url;
    return typeof url === "string" && isSafeRedirect(url) ? url : null;
  }
  return <ConsentCard {...props} onAnswer={onAnswer} />;
}
