import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { organisations } from "@opentab/db/schema";
import {
  createTestDb,
  testOrg,
  type TestDatabase,
} from "@opentab/db/test-utils";
import { companyToday } from "@/lib/inbox";
import { countryZone } from "@/lib/country/client";
import { COUNTRIES } from "@/lib/country/countries";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => {
  await teardown();
});

const orgIn = async (countryCode: string) => {
  const id = randomUUID();
  await db
    .insert(organisations)
    .values(testOrg({ id, name: "Org", slug: `o-${id}`, countryCode }));
  return id;
};
const NIGHT = new Date("2027-01-01T23:30:00Z");

describe("companyToday", () => {
  it("is the day in the country's zone", async () => {
    expect(await companyToday(db, await orgIn("GR"), NIGHT)).toBe("2027-01-02");
  });

  it("is the UTC day for a country that names no zone", async () => {
    expect(await companyToday(db, await orgIn("CH"), NIGHT)).toBe("2027-01-01");
  });
});

describe("countryZone", () => {
  it.each(COUNTRIES.map((load) => [load().code, load()] as const))(
    "is the zone lib/country names for %s",
    (code, provider) => {
      expect(countryZone(code)).toBe(provider.defaultTimeZone ?? "UTC");
    },
  );
});
