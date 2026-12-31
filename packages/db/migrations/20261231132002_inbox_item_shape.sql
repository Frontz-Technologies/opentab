DROP INDEX "inbox_item_org_sha256_idx";--> statement-breakpoint
ALTER TABLE "inbox_item" ALTER COLUMN "kind" SET DATA TYPE varchar(20);--> statement-breakpoint
ALTER TABLE "inbox_item" ADD COLUMN "is_receipt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_item" ADD COLUMN "file_id" uuid;--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_file_fk" FOREIGN KEY ("org_id","file_id") REFERENCES "public"."file"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_item_file_idx" ON "inbox_item" USING btree ("org_id","file_id");--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "country_code";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "content_sha256";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "file_path";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "file_name";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "mime_type";--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "file_size";--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_org_id_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_kind_check" CHECK (("inbox_item"."direction" = 'purchase' AND "inbox_item"."kind" IN ('bill', 'supplier_credit')) OR ("inbox_item"."direction" = 'sale' AND "inbox_item"."kind" IN ('invoice', 'credit_note')));--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_status_check" CHECK (("inbox_item"."status" = 1 AND "inbox_item"."document_id" IS NULL) OR ("inbox_item"."status" = 2 AND "inbox_item"."document_id" IS NOT NULL) OR "inbox_item"."status" = 3);--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_receipt_check" CHECK (NOT "inbox_item"."is_receipt" OR "inbox_item"."kind" IN ('bill', 'invoice'));