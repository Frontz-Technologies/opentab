import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { isDemoRefusedAuthPath } from "@/lib/permissions";

/** Only the refused paths read the session, so no other request pays for it. */
export function demoLimitsPlugin(): BetterAuthPlugin {
  return {
    id: "demo-limits",
    hooks: {
      before: [
        {
          matcher: (ctx) => isDemoRefusedAuthPath(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const found = await getSessionFromCtx(ctx);
            const user = found?.user as { isDemo?: boolean } | undefined;
            if (user?.isDemo === true) {
              throw new APIError("FORBIDDEN", {
                code: "DEMO_LIMIT",
                message: "Not available in the demo account.",
              });
            }
          }),
        },
      ],
    },
  };
}
