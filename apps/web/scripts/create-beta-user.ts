/**
 * Provision a closed-beta user: signUpEmail, then requestPasswordReset. The
 * reset URL is emailed, not returned by the API; printed if SMTP is unset.
 *
 * Usage from apps/web (DATABASE_URL and APP_URL set):
 *   pnpm exec tsx --conditions=react-server scripts/create-beta-user.ts <email> "<full name>" <country code> <currency> ["<org name>"]
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config(); // .env

import { auth } from "../lib/auth-server";
import { randomBytes } from "node:crypto";
import { companyChoiceSchema } from "../lib/entities/company";

async function main() {
  const [, , email, name, country, currency, orgNameArg] = process.argv;
  if (!email || !name || !country || !currency) {
    console.error(
      "Usage: pnpm exec tsx --conditions=react-server scripts/create-beta-user.ts <email> '<name>' <country code> <currency> [orgName]",
    );
    process.exit(1);
  }
  if (!companyChoiceSchema.safeParse({ country, currency }).success) {
    console.error(`Invalid country "${country}" or currency "${currency}".`);
    console.error(
      "Usage: pnpm exec tsx --conditions=react-server scripts/create-beta-user.ts <email> '<name>' <country code> <currency> [orgName]",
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
      // Spread: Better Auth types its own body fields only.
      ...{ country, currency },
    },
  });
  console.log(`✅ User created`);

  // Org auto-created as "<name>'s Company"; custom orgName needs renaming.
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
