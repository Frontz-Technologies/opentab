ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_inbox_item_id_inbox_item_id_fk";
--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_inbox_item_fk" FOREIGN KEY ("org_id","inbox_item_id") REFERENCES "public"."inbox_item"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_flag_inbox_item_idx" ON "document_flag" USING btree ("org_id","inbox_item_id");