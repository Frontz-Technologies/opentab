ALTER TABLE "inbound_document" ADD COLUMN "pdf_state" varchar(20);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "pdf_reason" varchar(40);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "pdf_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "pdf_next_attempt_at" timestamp;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "pdf_url_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "pdf_host" varchar(255);--> statement-breakpoint
CREATE INDEX "inbound_document_pdf_state_idx" ON "inbound_document" USING btree ("pdf_state","pdf_next_attempt_at");