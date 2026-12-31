DROP INDEX "inbox_item_org_sha256_idx";--> statement-breakpoint
ALTER TABLE "inbox_item" ADD COLUMN "file_id" uuid;--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_file_fk" FOREIGN KEY ("org_id","file_id") REFERENCES "public"."file"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_item_file_idx" ON "inbox_item" USING btree ("org_id","file_id");--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "content_sha256";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "file_path";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "file_name";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "mime_type";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "file_size";