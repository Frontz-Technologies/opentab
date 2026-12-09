/**
 * Manually provision a closed-beta user.
 *
 * Usage from apps/web (with DATABASE_URL and APP_URL set):
 *   pnpm exec tsx --conditions=react-server scripts/create-beta-user.ts <email> "<full name>" ["<org name>"]
 *
 * Behavior:
 *   1. Calls better-auth signUpEmail with a long random temp password (user can never log in with it)
 *   2. Auth-server's databaseHooks creates the org automatically
 *   3. Calls auth.api.requestPasswordReset which fires the configured
 *      sendResetPassword hook (SMTP). The reset URL/token is NOT returned by
 *      the API — it is delivered via the configured email transport. If SMTP
 *      is not configured, the reset URL is printed by this command.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config(); // .env

import { auth } from "../lib/auth-server";
import { randomBytes } from "node:crypto";

async function main() {
  const [, , email, name, orgNameArg] = process.argv;
  if (!email || !name) {
    console.error(
      "Usage: pnpm exec tsx --conditions=react-server scripts/create-beta-user.ts <email> '<name>' [orgName]",
    );
    process.exit(1);
  }

  // The mail transport throws without a user and password, and better-auth
  // swallows that error, so fail here before a user is created.
  if (
    process.env.EMAIL_SMTP_HOST &&
    (!process.env.EMAIL_SMTP_USER ||
      !process.env.EMAIL_SMTP_PASSWORD ||
      !process.env.EMAIL_FROM_ADDRESS)
  ) {
    console.error(
      "EMAIL_SMTP_HOST is set but EMAIL_SMTP_USER, EMAIL_SMTP_PASSWORD or EMAIL_FROM_ADDRESS is missing. Set all three, or unset EMAIL_SMTP_HOST to print the reset URL instead.",
    );
    process.exit(1);
  }

  const tempPassword = randomBytes(32).toString("base64url");

  console.log(`→ Creating user: ${email}`);
  await auth.api.signUpEmail({
    body: {
      email,
      name,
      password: tempPassword,
    },
  });
  console.log(`✅ User created`);

  // The auth.databaseHooks.user.create.after will have created an org
  // named "<name>'s Company" automatically. If a custom orgName was passed,
  // log that the user can rename the org from Settings.
  if (orgNameArg) {
    console.log(
      `   Note: org was auto-created from name. Rename to "${orgNameArg}" from Settings → Organisation after first login.`,
    );
  }

  console.log(`→ Triggering password reset email...`);
  // Direct in-process call — no LB round-trip, no fetch failure modes.
  // better-auth fires the configured sendResetPassword hook (SMTP).
  await auth.api.requestPasswordReset({
    body: { email, redirectTo: "/reset-password" },
  });

  console.log(
    `✅ Password-reset requested for ${email}. This does not confirm delivery.`,
  );
  console.log(`   If SMTP is not configured, look above for the reset URL.`);

  console.log(
    `\n🎉 Done. Tell ${name} to check their inbox or visit /forgot-password.`,
  );
}

// The auth module keeps the database pool (and Redis) open, which would keep
// this process alive after success, so exit explicitly.
main().then(
  () => process.exit(0),
  (err) => {
    console.error("Failed:", err);
    process.exit(1);
  },
);
