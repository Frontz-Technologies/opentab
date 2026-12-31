import { randomUUID } from "node:crypto";
import { organisations, orgMemberships } from "@opentab/db/schema";
import {
  createCompanySchema,
  type CreateCompanyInput,
} from "@/lib/entities/company";
import { inOrg } from "@/lib/tenancy";
import { generateUniqueSlug } from "@/lib/utils";

export type NewCompany = CreateCompanyInput & {
  userId: string;
  isDemo?: boolean;
};

/**
 * Makes a company and its owner's membership, both or neither, and returns the
 * company's id. The only insert into `organisation`. The currency is the one the
 * person chose: the country never decides it.
 */
export async function createCompany({
  userId,
  isDemo = false,
  ...choice
}: NewCompany): Promise<string> {
  const { name, country, currency } = createCompanySchema.parse(choice);
  // Chosen here so that both inserts run in a scope for it: row-level security
  // allows nothing else.
  const orgId = randomUUID();
  await inOrg({ orgId, userId }, async (tx) => {
    await tx.insert(organisations).values({
      id: orgId,
      name,
      slug: generateUniqueSlug(name),
      countryCode: country,
      defaultCurrency: currency,
      isDemo,
    });
    await tx.insert(orgMemberships).values({
      userId,
      orgId,
      role: "owner",
      acceptedAt: new Date(),
    });
  });
  return orgId;
}
