ALTER TABLE "user" ADD COLUMN "is_demo" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "user" SET "is_demo" = true
WHERE lower("email") = 'demo@opentab.dev'
  AND "id" IN (
    SELECT m."user_id" FROM "org_membership" m
    JOIN "organisation" o ON o."id" = m."org_id"
    WHERE o."is_demo"
  );
