ALTER TABLE "accountant_package" ADD COLUMN "share_password_hash" text;--> statement-breakpoint
ALTER TABLE "accountant_package" ADD COLUMN "share_max_downloads" integer;--> statement-breakpoint
ALTER TABLE "accountant_package" ADD COLUMN "share_failed_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "accountant_package" ADD COLUMN "share_locked_until" timestamp;--> statement-breakpoint
ALTER TABLE "accountant_package" ADD CONSTRAINT "accountant_package_share_secrets_check" CHECK (("accountant_package"."share_token_hash" IS NULL) = ("accountant_package"."share_password_hash" IS NULL));