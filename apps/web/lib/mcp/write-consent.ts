import { APIError, type createAuthMiddleware } from "better-auth/api";
import { can, type Role } from "@/lib/permissions";

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

import { MCP_WRITE_SCOPE } from "./scopes";

const READ_SCOPE = "mcp:read";

/** Whether a person may give an app the write scope. */
export function canGrantWrite(role: string | null, isDemo: boolean): boolean {
  return !isDemo && !!role && can(role as Role, "books.write");
}

function refuse(description: string): APIError {
  return new APIError("BAD_REQUEST", {
    error: "invalid_request",
    error_description: description,
  });
}

/**
 * Runs before the consent answer. The library reads a missing `scope` as every
 * scope the app asked for, so an answer that leaves it out would grant write
 * nobody saw. When write was asked, the answer must list what it grants, and
 * write in that list needs read, a role that may write and a real person.
 */
export function refuseUnseenWrite(
  ctx: HookContext,
  role: string | null,
  isDemo: boolean,
): void {
  const body = ctx.body as
    { accept?: unknown; scope?: unknown; oauth_query?: unknown } | undefined;
  if (body?.accept !== true || typeof body.oauth_query !== "string") return;
  // An altered query fails the library's signature check, which runs next.
  const asked = (new URLSearchParams(body.oauth_query).get("scope") ?? "")
    .split(" ")
    .filter(Boolean);
  if (!asked.includes(MCP_WRITE_SCOPE)) return;
  if (typeof body.scope !== "string") {
    throw refuse("the answer must list the scopes it grants");
  }
  const granted = body.scope.split(" ");
  if (!granted.includes(MCP_WRITE_SCOPE)) return;
  if (!granted.includes(READ_SCOPE) || !canGrantWrite(role, isDemo)) {
    throw refuse("this write scope cannot be granted");
  }
}
