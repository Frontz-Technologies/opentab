import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/index.ts",
  out: "./migrations",
  dialect: "postgresql",
  // Timestamps instead of 0015, 0016: two branches no longer claim one number.
  migrations: { prefix: "timestamp" },
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
