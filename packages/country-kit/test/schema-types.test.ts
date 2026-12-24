import { describe, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import type {
  CountryProvider,
  Integration,
  countryProviderSchema,
} from "../src/index";

type SchemaInput = z.input<typeof countryProviderSchema>;
type Assert<T extends true> = T;

// Compile-time ties between the schema and the interface: a field added to
// one and not the other fails `tsc`.
// looseObject adds an index signature; keep only the named keys.
type Named = {
  [K in keyof SchemaInput as string extends K ? never : K]: SchemaInput[K];
};
type SchemaKeys = keyof Named;
type RequiredProviderKeys = {
  [K in keyof CountryProvider]-?: object extends Pick<CountryProvider, K>
    ? never
    : K;
}[keyof CountryProvider];

// Every CountryProvider is valid schema input (integrations are looseObjects,
// which an interface cannot satisfy structurally, so only their kind and label
// are checked below).
export type _AssignableToSchema = Assert<
  Omit<CountryProvider, "integrations"> extends Omit<Named, "integrations">
    ? true
    : false
>;
// Required fields of the interface and the schema match, in both directions.
export type _IntegrationFields = Assert<
  Pick<Integration, "kind" | "label"> extends Pick<
    Named["integrations"][number],
    "kind" | "label"
  >
    ? true
    : false
>;
export type _SchemaCoversInterface = Assert<
  RequiredProviderKeys extends SchemaKeys ? true : false
>;
export type _InterfaceCoversSchema = Assert<
  Exclude<SchemaKeys, RequiredProviderKeys> extends never ? true : false
>;

describe("schema and CountryProvider", () => {
  it("name the same required fields (checked by tsc)", () => {
    expectTypeOf<RequiredProviderKeys>().toEqualTypeOf<SchemaKeys>();
  });
});
