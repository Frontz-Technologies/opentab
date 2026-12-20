// Re-export of the app pool until the shared db is retired (see lib/tenancy).
export { appDb as db } from "./tenancy/pool";
