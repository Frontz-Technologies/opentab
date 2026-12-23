ALTER TABLE "user" ADD COLUMN "is_demo" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "user" SET "is_demo" = true WHERE lower("email") = 'demo@opentab.dev';
