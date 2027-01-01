// The rate cache belongs to no organisation, so it is read and written on the
// app pool, outside any tenant scope. Only lib/fx uses this.
export { db as rateCacheDb } from "@/lib/db";
