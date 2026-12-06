ALTER TABLE "inbound_document" ADD COLUMN "document_number" varchar(100);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "document_number_normalized" varchar(100);--> statement-breakpoint
CREATE INDEX "inbound_document_org_vat_number_idx" ON "inbound_document" USING btree ("org_id","counterparty_tax_id","document_number_normalized");