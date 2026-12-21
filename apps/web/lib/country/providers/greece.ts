import { greekProvider } from "@opentab/country-gr";
import type { CountryProvider } from "@opentab/country-kit";
import { MydataIntegration } from "./gr/integrations/mydata";

/** The package's provider plus the myDATA integration that still lives in core. */
export const greeceProvider: CountryProvider = {
  ...greekProvider,
  // A getter: the myDATA module can be mid-load when this object is built.
  get integrations() {
    return [MydataIntegration];
  },
};
