// Re-export of the app pool until the shared db is retired (see lib/tenancy).
// The only bridge: nothing else imports lib/tenancy/pool.
export { appDb as db } from "@/lib/tenancy/pool";
