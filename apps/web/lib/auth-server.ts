import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { isIP } from "node:net";
import * as schema from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { cleanQueryErrors } from "@opentab/db/query-error";
import { db } from "./db";
import { deriveTrustedOrigins } from "./auth-trusted-origins";
import { createLogger } from "./logging/logger";
import { mcpAuthOptions } from "./mcp";
import { createAuthRateLimitStorage } from "./rate-limit";
import { createCompany } from "./company";
import { companyChoiceSchema } from "@/lib/entities";
import {
  demoClosedPlugin,
  demoLimitsPlugin,
  isDemoAddress,
  isDemoModeEnabled,
  isDemoUser,
  isDemoUserClosed,
} from "./demo";

const log = createLogger("auth");

/** What the adapter and its transactions throw is a `QueryError`. */
function cleanAdapter<T extends object>(adapter: T): T {
  const entries = Object.entries(adapter).map(([name, value]) => [
    name,
    typeof value !== "function"
      ? value
      : (...args: unknown[]) => {
          if (name === "transaction") {
            const run = args[0] as (trx: object) => Promise<unknown>;
            args = [(trx: object) => run(cleanAdapter(trx))];
          }
          return cleanQueryErrors(async () => value(...args));
        },
  ]);
  return Object.fromEntries(entries) as T;
}

const adapterFor = drizzleAdapter(db, { provider: "pg", schema });

function readTrustedProxies(value: string | undefined): string[] {
  if (!value?.trim()) return [];

  const proxies = value.split(",").map((entry) => entry.trim());
  for (const proxy of proxies) {
    const [address, prefix, extra] = proxy.split("/");
    const family = address.includes("%") ? 0 : isIP(address);
    // Better Auth matches IPv4-mapped IPv6 addresses as IPv4.
    const mappedIPv4 =
      family === 6 &&
      new URL(`http://[${address}]`).hostname.startsWith("[::ffff:");
    const maxPrefix = family === 4 || mappedIPv4 ? 32 : 128;
    if (
      !family ||
      extra !== undefined ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) ||
          Number(prefix) === 0 ||
          Number(prefix) > maxPrefix))
    ) {
      throw new Error(
        "TRUSTED_PROXIES must list proxy IP addresses or CIDRs with nonzero prefixes, separated by commas",
      );
    }
  }
  return proxies;
}

const trustedProxies = readTrustedProxies(process.env.TRUSTED_PROXIES);

// Off by default (FEATURE_MCP). When on, a bad NEXT_PUBLIC_APP_URL throws here.
const mcpOptions = mcpAuthOptions();

const mcpPlugins: BetterAuthPlugin[] =
  "plugins" in mcpOptions ? (mcpOptions.plugins as BetterAuthPlugin[]) : [];

const mcpDisabledPaths: string[] =
  "disabledPaths" in mcpOptions ? (mcpOptions.disabledPaths as string[]) : [];

export const auth = betterAuth({
  // APP_URL is set at container runtime and is also used for reset links
  // created by the owner provisioning command, which has no HTTP request.
  baseURL: process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || undefined,
  // Last, so that with MCP on its pinned base URL wins.
  ...mcpOptions,
  plugins: [...mcpPlugins, demoClosedPlugin(), demoLimitsPlugin()],
  trustedOrigins: deriveTrustedOrigins,
  // No HTTP sign-up; `auth.api.signUpEmail` stays for owner provisioning.
  // Extends the paths MCP turns off instead of replacing them.
  disabledPaths: [
    ...mcpDisabledPaths,
    ...(process.env.PUBLIC_REGISTRATION === "off" ? ["/sign-up/email"] : []),
  ],
  advanced: {
    ipAddress: {
      // In local-only mode no request headers are trusted. Better Auth uses
      // its shared per-path bucket when it cannot resolve a client IP.
      ipAddressHeaders: trustedProxies.length ? ["x-forwarded-for"] : [],
      trustedProxies,
    },
  },
  // Shared across instances. When Redis is down every path is refused
  // (429) except session reads. Sign-out is never limited.
  rateLimit: {
    customStorage: createAuthRateLimitStorage({
      secret: process.env.BETTER_AUTH_SECRET,
    }),
    customRules: { "/sign-out": false },
  },
  database: (options: Parameters<typeof adapterFor>[0]) =>
    cleanAdapter(adapterFor(options)),
  emailAndPassword: {
    enabled: true,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      // No mail for the shared demo account, on or off: nobody owns its inbox.
      // A closed one is refused too, marked or not.
      if (
        await cleanQueryErrors(
          async () =>
            (await isDemoUser(user.id, db)) ||
            (await isDemoUserClosed(user.id, db)),
        )
      ) {
        return;
      }
      // Self-hosters without SMTP configured: log the reset URL so they
      // can copy it into the user's chat. Never block the reset flow.
      if (!process.env.EMAIL_SMTP_HOST) {
        log.warn(
          "EMAIL_SMTP_HOST unset — emitting password-reset URL to logs",
          {
            userEmail: user.email,
            url,
          },
        );
        return;
      }
      const { sendEmail } = await import("./email/transport");
      await sendEmail({
        to: user.email,
        subject: "Reset your password",
        text: `Hello ${user.name ?? ""},

You requested a password reset for your account.

Click the link below to set a new password (valid for 1 hour):

${url}

If you didn't request this, you can safely ignore this email.`,
      });
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
  },
  user: {
    additionalFields: {
      // The shared demo account. Only the server sets it: no sign-up or
      // profile update can.
      isDemo: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
    },
  },
  databaseHooks: {
    // Every way in ends in a new session: password, reset, consent.
    session: {
      create: {
        before: async (newSession) => {
          if (
            await cleanQueryErrors(() =>
              isDemoUserClosed(newSession.userId, db),
            )
          ) {
            throw new APIError("FORBIDDEN", {
              message: "The demo account works only while the demo is on.",
            });
          }
        },
      },
    },
    user: {
      create: {
        before: async (user, ctx) => {
          const demo = isDemoAddress(user.email);
          // Reserve the demo account. A person's sign-up comes as a request
          // and reads like any taken address; only the server makes it.
          if (demo && ctx?.request) {
            throw new APIError("UNPROCESSABLE_ENTITY", {
              code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
              message: "User already exists. Use another email.",
            });
          }
          if (demo && !isDemoModeEnabled()) {
            throw new APIError("FORBIDDEN", {
              message: "The demo account works only while the demo is on.",
            });
          }
          // Refused before the user row exists.
          if (!companyChoiceSchema.safeParse(ctx?.body).success) {
            throw new APIError("BAD_REQUEST", {
              code: "COMPANY_REQUIRED",
              message:
                "Choose the country of your business, your time zone and the currency of your books.",
            });
          }
          if (demo) return { data: { ...user, isDemo: true } };
        },
        after: async (user, ctx) => {
          try {
            await createCompany({
              userId: user.id,
              name: `${user.name}'s Company`,
              ...companyChoiceSchema.parse(ctx?.body),
            });
          } catch (error) {
            // Runs after the user row commits. Without an organisation the
            // account is unusable and a retry says the user exists, so remove
            // the user.
            await cleanQueryErrors(async () =>
              db.delete(schema.users).where(eq(schema.users.id, user.id)),
            );
            throw error;
          }
        },
      },
    },
  },
});
