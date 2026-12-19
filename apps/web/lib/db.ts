import { createDb } from "@opentab/db";
import { guardSharedDb } from "./db-scope";

export const db = guardSharedDb(createDb(process.env.DATABASE_URL!));
