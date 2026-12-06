/**
 * Dev script: run one catalogue tool for an organisation and print the JSON.
 * Lets you compare tool output with the report pages and with SQL.
 *
 * Usage (from apps/web, DATABASE_URL set in .env.local):
 *   pnpm tsx scripts/run-tool.ts <tool_name> <org-slug> ['<json input>']
 *
 * Runs as the organisation's first owner (or first member). Read-only.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { eq } from "drizzle-orm";
import { organisations, orgMemberships, users } from "@opentab/db/schema";
import { db } from "../lib/db";
import {
  buildToolContext,
  getCatalogueTool,
  executeTool,
  catalogueTools,
  ToolError,
} from "../lib/tool-catalogue";

async function main() {
  const [, , toolName, slug, rawJson] = process.argv;
  const tool = toolName ? getCatalogueTool(toolName) : undefined;
  if (!tool || !slug) {
    console.error(
      `Usage: pnpm tsx scripts/run-tool.ts <tool> <org-slug> ['<json>']\nTools: ${catalogueTools.map((t) => t.name).join(", ")}`,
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
    .select({
      userId: orgMemberships.userId,
      role: orgMemberships.role,
      timezone: users.timezone,
      locale: users.locale,
    })
    .from(orgMemberships)
    .innerJoin(users, eq(users.id, orgMemberships.userId))
    .where(eq(orgMemberships.orgId, org.id));
  const member = members.find((m) => m.role === "owner") ?? members[0];
  if (!member) {
    console.error("Organisation has no members");
    process.exit(1);
  }

  const ctx = buildToolContext({
    userId: member.userId,
    locale: member.locale ?? "en",
    orgId: org.id,
    countryCode: org.countryCode ?? null,
    baseCurrency: org.defaultCurrency,
    role: member.role as "owner" | "admin" | "member" | "accountant",
    timeZone: member.timezone,
  });
  const out = await executeTool(tool, ctx, rawJson ? JSON.parse(rawJson) : {});
  console.log(JSON.stringify(out, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof ToolError ? err.message : err);
    process.exit(1);
  });
