import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { isDemoAccountClosed, rememberAuthContext } from "./account";
import { isDemoModeEnabled } from "./reset";

/** Endpoints a closed account may still call: ending its own session. */
const OPEN_PATHS = new Set(["/sign-out"]);

const closedAnswer = () =>
  new APIError("FORBIDDEN", {
    message: "The demo account works only while the demo is on.",
  });

/**
 * Every auth endpoint that carries a session is refused for a closed demo
 * account, so the check of an unmarked demo address has run before anything
 * can change the account. Requests without a session cookie cost nothing.
 */
export function demoClosedPlugin(): BetterAuthPlugin {
  return {
    id: "demo-closed",
    // The object, not its fields: Better Auth replaces `internalAdapter` later.
    init: (ctx) => {
      rememberAuthContext(ctx);
    },
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            !isDemoModeEnabled() &&
            !OPEN_PATHS.has(ctx.path ?? "") &&
            ctx.path !== "/get-session",
          handler: createAuthMiddleware(async (ctx) => {
            const found = await getSessionFromCtx(ctx);
            if (!found) {
              // A cookie with no session behind it is a failed lookup or a
              // stale cookie: look once more, let an error through.
              const token = await ctx.getSignedCookie(
                ctx.context.authCookies.sessionToken.name,
                ctx.context.secret,
              );
              const again = token
                ? await ctx.context.internalAdapter.findSession(token)
                : null;
              if (again && (await isDemoAccountClosed(again.user))) {
                throw closedAnswer();
              }
              return;
            }
            if (await isDemoAccountClosed(found.user)) throw closedAnswer();
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => !isDemoModeEnabled() && ctx.path === "/get-session",
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned as {
              user?: { isDemo?: boolean | null; email?: string | null };
            } | null;
            if (returned?.user && (await isDemoAccountClosed(returned.user))) {
              return ctx.json(null);
            }
          }),
        },
      ],
    },
  };
}
