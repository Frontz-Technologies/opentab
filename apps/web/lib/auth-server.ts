import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import * as schema from "@opentab/db/schema";
import { generateUniqueSlug } from "./utils";
import { db } from "./db";
import { deriveTrustedOrigins } from "./auth-trusted-origins";
import { createLogger } from "./logging/logger";

const log = createLogger("auth");

export const auth = betterAuth({
  // APP_URL is set at container runtime and is also used for reset links
  // created by the owner provisioning command, which has no HTTP request.
  baseURL: process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || undefined,
  trustedOrigins: deriveTrustedOrigins,
  // Disable the HTTP endpoint while keeping auth.api.signUpEmail available
  // to the in-process owner provisioning command.
  disabledPaths:
    process.env.PUBLIC_REGISTRATION === "off" ? ["/sign-up/email"] : undefined,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
  }),
  emailAndPassword: {
    enabled: true,
    sendResetPassword: async ({ user, url }) => {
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
    cookieCache: {
      enabled: true,
      maxAge: 60 * 5,
    },
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          const orgName = `${user.name}'s Company`;
          const slug = generateUniqueSlug(orgName);

          const [org] = await db
            .insert(schema.organisations)
            .values({ name: orgName, slug })
            .returning();

          await db.insert(schema.orgMemberships).values({
            userId: user.id,
            orgId: org.id,
            role: "owner",
            acceptedAt: new Date(),
          });
        },
      },
    },
  },
});
