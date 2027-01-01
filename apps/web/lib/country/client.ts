import { greekFacts } from "./providers/gr/facts";

// Not the registry: it leads back into lib/inbox.
const FACTS = [greekFacts];

/** A country's time zone, UTC where it names none. A test compares this with the registry. */
export const countryZone = (code: string): string =>
  FACTS.find((p) => p.code === code)?.defaultTimeZone ?? "UTC";
