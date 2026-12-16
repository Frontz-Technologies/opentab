ALTER TABLE "inbound_document" ADD COLUMN "source_gross_amount" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "self_assessed_vat" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "review_reason" varchar(40);