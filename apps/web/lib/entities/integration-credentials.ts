import { z } from "zod";

/** Names an integration of the organisation's country by its page slug or kind. */
export const integrationSlugSchema = z.strictObject({
  slug: z.string().min(1).max(100),
});

/** The fields are checked against the integration's own schema in the handler. */
export const saveIntegrationCredentialsSchema = z.strictObject({
  slug: z.string().min(1).max(100),
  values: z.record(z.string(), z.unknown()),
});
