// T-5: the seeded Greek rates agree with the country package and carry real dates and sources.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;

type Seed = {
  category_code: string;
  rate: string;
  valid_from: string;
  valid_to: string | null;
  source_url: string;
};
let rows: Seed[];

const VAT_JSON = join(
  __dirname,
  "../../../../packages/country-gr/src/tax-tables/vat.json",
);

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  const res = await db.execute(
    sql`select category_code, rate::float::text as rate, valid_from::text as valid_from, valid_to::text as valid_to, source_url from tax_rate where country_code = 'GR' and tax_type = 'vat'`,
  );
  rows = res.rows as Seed[];
});

afterAll(async () => {
  await teardown();
});

describe("Greek vat rates in tax_rate", () => {
  it("equal the rates of the country package that are valid now", () => {
    const pkg = JSON.parse(readFileSync(VAT_JSON, "utf8")) as {
      entries: {
        toYear: number | null;
        values: { rates: { rate: number }[] };
      }[];
    };
    const current = pkg.entries.find((e) => e.toYear === null);
    const expected = current!.values.rates
      .map((r) => r.rate)
      .sort((a, b) => a - b);
    const seeded = rows
      .filter((r) => r.valid_to === null)
      .map((r) => Number(r.rate))
      .sort((a, b) => a - b);
    expect(seeded).toEqual(expected);
  });

  it("keep a zero rate as exempt (E), never zero rated (Z)", () => {
    // BR-Z-10 forbids an exemption reason on Z; Greek 0 % is an exemption.
    const zero = rows.filter((r) => Number(r.rate) === 0);
    expect(zero.map((r) => r.category_code)).toEqual(["E"]);
  });

  it("start on the dates the law gives", () => {
    const start = (category: string, rate: number) =>
      rows.find((r) => r.category_code === category && Number(r.rate) === rate)
        ?.valid_from;
    // ν. 4389/2016 (ΦΕΚ Α' 94/27.5.2016): 24 % from 1 June 2016.
    expect(start("S", 24)).toBe("2016-06-01");
    // ν. 3899/2010 arts 4 and 19, circular ΠΟΛ.1003/2011: 13 % from 1 January 2011.
    expect(start("S", 13)).toBe("2011-01-01");
    // ν. 4334/2015: 6 % (was 6.5 %) from 20 July 2015.
    expect(start("S", 6)).toBe("2015-07-20");
    // ν. 2859/2000 (VAT Code, in force from its publication on 7 November 2000).
    expect(start("E", 0)).toBe("2000-11-07");
  });

  it("name a source that states the rate", () => {
    const urls = Object.fromEntries(
      rows.map((r) => [`${r.category_code}${Number(r.rate)}`, r.source_url]),
    );
    // Law texts and the circular for the three rates; the myDATA specification
    // (vatCategory 7, "Without VAT", 0 %) for the zero rate.
    expect(urls.S24).toContain("4389-2016");
    expect(urls.S13).toContain("pol-1003-3-1-2011");
    expect(urls.S6).toContain("4334-2015");
    expect(urls.E0).toContain("myDATA%20API%20Documentation");
    for (const url of Object.values(urls)) expect(url).toMatch(/^https:\/\//);
  });
});
