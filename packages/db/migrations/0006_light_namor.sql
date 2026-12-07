CREATE TABLE "accountant_package" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period" varchar(7) NOT NULL,
	"status" varchar(20) DEFAULT 'building' NOT NULL,
	"file_path" text,
	"file_size" bigint,
	"entry_count" integer,
	"missing_count" integer,
	"share_token_hash" varchar(64),
	"share_password_hash" text,
	"share_max_downloads" integer,
	"share_expires_at" timestamp,
	"share_revoked_at" timestamp,
	"share_access_count" integer DEFAULT 0 NOT NULL,
	"share_failed_attempts" integer DEFAULT 0 NOT NULL,
	"share_locked_until" timestamp,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp,
	CONSTRAINT "accountant_package_share_secrets_check" CHECK (("accountant_package"."share_token_hash" IS NULL) = ("accountant_package"."share_password_hash" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "accountant_package" ADD CONSTRAINT "accountant_package_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accountant_package" ADD CONSTRAINT "accountant_package_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accountant_package_org_period_idx" ON "accountant_package" USING btree ("org_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "accountant_package_share_token_hash_idx" ON "accountant_package" USING btree ("share_token_hash") WHERE "accountant_package"."share_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "accountant_package_building_idx" ON "accountant_package" USING btree ("org_id","period") WHERE "accountant_package"."status" = 'building';