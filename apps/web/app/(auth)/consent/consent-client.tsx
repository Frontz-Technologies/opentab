"use client";

import { authClient } from "@/lib/auth-client";
import { isSafeRedirect } from "@/lib/safe-redirect";
import { MCP_WRITE_SCOPE } from "@/lib/mcp/scopes";
import { ConsentCard } from "./consent-card";

type Props = Omit<React.ComponentProps<typeof ConsentCard>, "onAnswer"> & {
  /** Everything the app asked for. Write is dropped unless the box is ticked. */
  scopes: string[];
};

/**
 * Answers the signed authorize request. The OAuth client plugin sends the
 * signed oauth_query from this page's address, so the server knows which
 * request is answered; nothing from the page is trusted.
 */
export function ConsentClient({ scopes, ...props }: Props) {
  async function onAnswer(
    accept: boolean,
    suggest: boolean,
  ): Promise<string | null> {
    // Always the full list: a missing field would grant all that was asked.
    const granted = scopes.filter((s) => s !== MCP_WRITE_SCOPE || suggest);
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
