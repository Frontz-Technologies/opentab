import tseslint from "typescript-eslint";
import { countryPackageConfig } from "../eslint.country.mjs";

export default countryPackageConfig(tseslint, import.meta.dirname);
