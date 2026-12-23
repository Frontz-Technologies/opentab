import { z } from "zod";

/** Output pieces shared by the areas. Dates leave as ISO strings. */
export const nullableText = z.string().nullable();
export const isoDate = z.iso.datetime();
