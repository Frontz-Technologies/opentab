import { greekProvider } from "@opentab/country-gr";
import type { CountryProvider } from "@opentab/country-kit";
import { resolveDocumentType } from "./gr/integrations/mydata/document-types";
import { resolveClassification } from "./gr/integrations/mydata/classification-codes";
import { MydataIntegration } from "./gr/integrations/mydata";

/** The package's provider plus the myDATA parts that still live in core. */
export const greeceProvider: CountryProvider = {
  ...greekProvider,
  resolveDocumentType,
  resolveClassification,
  // A getter: the myDATA module can be mid-load when this object is built.
  get integrations() {
    return [MydataIntegration];
  },
};
