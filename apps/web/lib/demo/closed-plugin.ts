import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { isDemoAccountClosed } from "./account";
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
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            !isDemoModeEnabled() &&
            !OPEN_PATHS.has(ctx.path ?? "") &&
            ctx.path !== "/get-session",
          handler: createAuthMiddleware(async (ctx) => {
            const found = await getSessionFromCtx(ctx);
            if (found && (await isDemoAccountClosed(found.user))) {
              throw closedAnswer();
            }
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
