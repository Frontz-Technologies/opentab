import { z } from "zod";
import { canonicalTimeZone } from "@/lib/iso-date";

/** An IANA zone, stored under the runtime's name for it. */
export const timeZoneSchema = z
  .string()
  .max(64)
  .overwrite((zone) => canonicalTimeZone(zone) ?? zone)
  .refine((zone) => canonicalTimeZone(zone) !== null, "time_zone_invalid");
