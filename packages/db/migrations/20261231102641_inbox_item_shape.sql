ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_inbox_item_id_inbox_item_id_fk";
--> statement-breakpoint
ALTER TABLE "inbox_item" ALTER COLUMN "kind" SET DATA TYPE varchar(20);--> statement-breakpoint
ALTER TABLE "inbox_item" ADD COLUMN "is_receipt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "document_flag_inbox_item_idx" ON "document_flag" USING btree ("org_id","inbox_item_id");--> statement-breakpoint
ALTER TABLE "inbox_item" DROP COLUMN "country_code";--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_org_id_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_kind_check" CHECK (("inbox_item"."direction" = 'purchase' AND "inbox_item"."kind" IN ('bill', 'supplier_credit')) OR ("inbox_item"."direction" = 'sale' AND "inbox_item"."kind" IN ('invoice', 'credit_note')));--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_status_check" CHECK ("inbox_item"."status" IN (1, 2, 3));