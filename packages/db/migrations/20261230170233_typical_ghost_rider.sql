DROP INDEX "fiscal_period_org_starts_on_idx";--> statement-breakpoint
ALTER TABLE "fiscal_period" ALTER COLUMN "closed_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "fiscal_period" ADD COLUMN "reopened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fiscal_period" ADD COLUMN "reopened_by_user_id" text;--> statement-breakpoint
ALTER TABLE "fiscal_period" ADD CONSTRAINT "fiscal_period_reopened_by_user_id_user_id_fk" FOREIGN KEY ("reopened_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_period_org_starts_on_idx" ON "fiscal_period" USING btree ("org_id","starts_on") WHERE "fiscal_period"."reopened_at" is null;