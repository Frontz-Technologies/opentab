import type { Contact } from "@opentab/db/schema";

/** The contact a `create_contact` result carries: dates come as ISO strings. */
export function contactFromResult(data: unknown): Contact {
  const c = data as Record<string, string>;
  return {
    ...c,
    createdAt: new Date(c.createdAt),
    updatedAt: new Date(c.updatedAt),
  } as unknown as Contact;
}
