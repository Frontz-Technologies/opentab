"use client";

import { authClient } from "@/lib/auth-client";
import { isSafeRedirect } from "@/lib/safe-redirect";
import { ConsentCard } from "./consent-card";

type Props = Omit<React.ComponentProps<typeof ConsentCard>, "onAnswer">;

/**
 * Answers the signed authorize request. The OAuth client plugin adds the
 * signed `oauth_query` from this page's address, so the server knows which
 * request is being answered; nothing from the page is trusted.
 */
export function ConsentClient(props: Props) {
  async function onAnswer(accept: boolean): Promise<string | null> {
    const result = await authClient.oauth2.consent({ accept });
    if (result.error) return null;
    const url = (result.data as { url?: string } | null)?.url;
    return typeof url === "string" && isSafeRedirect(url) ? url : null;
  }
  return <ConsentCard {...props} onAnswer={onAnswer} />;
}
