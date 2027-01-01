/**
 * Dev script: run one catalogue tool for an org and print its JSON. Runs as the
 * org's first owner; read-only.
 *
 * Usage from apps/web (DATABASE_URL in .env.local):
 *   pnpm tsx scripts/run-tool.ts <tool_name> <org-slug> ['<json input>']
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { eq } from "drizzle-orm";
import { createDb } from "@opentab/db";
import { organisations, orgMemberships, users } from "@opentab/db/schema";
import {
  buildContext,
  execute,
  registry,
  type CapabilityName,
} from "../lib/capabilities";
import type { Principal } from "../lib/permissions";

async function main() {
  // Its own pool: it finds the organisation by slug, which no tenant scope can.
  const db = createDb(process.env.DATABASE_URL!);
  const [, , toolName, slug, rawJson] = process.argv;
  const tool = toolName ? registry.get(toolName) : undefined;
  if (!tool || tool.effect !== "read" || !slug) {
    console.error(
      `Usage: pnpm tsx scripts/run-tool.ts <tool> <org-slug> ['<json>']\nTools: ${registry.capabilities
        .filter((c) => c.effect === "read")
        .map((c) => c.name)
        .join(", ")}`,
    );
    process.exit(1);
  }

  const [org] = await db
    .select()
    .from(organisations)
    .where(eq(organisations.slug, slug))
    .limit(1);
  if (!org) {
    console.error(`No organisation with slug "${slug}"`);
    process.exit(1);
  }
  const members = await db
    .select({ userId: orgMemberships.userId, role: orgMemberships.role })
    .from(orgMemberships)
    .where(eq(orgMemberships.orgId, org.id));
  const member = members.find((m) => m.role === "owner") ?? members[0];
  if (!member) {
    console.error("Organisation has no members");
    process.exit(1);
  }

  const [user] = await db
    .select({
      locale: users.locale,
      timezone: users.timezone,
      isDemo: users.isDemo,
    })
    .from(users)
    .where(eq(users.id, member.userId))
    .limit(1);
  if (!user) {
    console.error("Member has no user");
    process.exit(1);
  }
  const ctx = buildContext({
    principal: {
      orgId: org.id,
      userId: member.userId,
      role: member.role as Principal["role"],
      demo: user.isDemo,
    },
    countryCode: org.countryCode,
    baseCurrency: org.defaultCurrency,
    locale: user.locale,
    timeZone: user.timezone,
    db,
  });
  const result = await execute(
    tool.name as CapabilityName,
    rawJson ? JSON.parse(rawJson) : {},
    ctx,
  );
  console.log(JSON.stringify(result.ok ? result.data : result.error, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
