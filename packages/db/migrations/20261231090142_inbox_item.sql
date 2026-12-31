CREATE TABLE "inbox_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"country_code" varchar(2) NOT NULL,
	"kind" varchar(50) NOT NULL,
	"counterparty_tax_id" varchar(50),
	"counterparty_name" varchar(255),
	"counterparty_country" char(2),
	"amount" numeric(12, 2),
	"source_gross_amount" numeric(12, 2),
	"self_assessed_vat" numeric(12, 2),
	"booked_vat" numeric(12, 2),
	"review_reason" varchar(40),
	"currency" varchar(3),
	"issue_date" date,
	"external_ref" varchar(255),
	"source_uid" varchar(100),
	"withheld_amount" numeric(12, 2),
	"bare_number" varchar(100),
	"direction" varchar(10) NOT NULL,
	"document_number" varchar(100),
	"document_number_normalized" varchar(100),
	"raw_payload_json" jsonb,
	"source" varchar(30) DEFAULT 'mydata_received' NOT NULL,
	"content_sha256" varchar(64),
	"file_path" text,
	"file_name" varchar(255),
	"mime_type" varchar(100),
	"file_size" integer,
	"fetched_at" timestamp,
	"pdf_state" varchar(20),
	"pdf_reason" varchar(40),
	"pdf_attempts" integer DEFAULT 0 NOT NULL,
	"pdf_next_attempt_at" timestamp,
	"pdf_url_hash" varchar(64),
	"pdf_host" varchar(255),
	"link_method" varchar(30),
	"ignore_reason" text,
	"build_failure" varchar(40),
	"status" integer DEFAULT 1 NOT NULL,
	"document_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_item_direction_check" CHECK ("inbox_item"."direction" IN ('purchase', 'sale'))
);
--> statement-breakpoint
ALTER TABLE "inbox_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inbound_document" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY "org_isolation" ON "inbound_document" CASCADE;--> statement-breakpoint
DROP TABLE "inbound_document" CASCADE;--> statement-breakpoint
ALTER TABLE "document_flag" ADD COLUMN "inbox_item_id" uuid;--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_item" ADD CONSTRAINT "inbox_item_document_fk" FOREIGN KEY ("org_id","document_id") REFERENCES "public"."document"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_item_document_idx" ON "inbox_item" USING btree ("org_id","document_id");--> statement-breakpoint
CREATE INDEX "inbox_item_org_status_idx" ON "inbox_item" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "inbox_item_external_ref_idx" ON "inbox_item" USING btree ("external_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_item_org_source_ref_idx" ON "inbox_item" USING btree ("org_id","source","external_ref");--> statement-breakpoint
CREATE INDEX "inbox_item_org_sha256_idx" ON "inbox_item" USING btree ("org_id","content_sha256");--> statement-breakpoint
CREATE INDEX "inbox_item_pdf_state_idx" ON "inbox_item" USING btree ("pdf_state","pdf_next_attempt_at");--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_inbox_item_id_inbox_item_id_fk" FOREIGN KEY ("inbox_item_id") REFERENCES "public"."inbox_item"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_flag_open_kind_idx" ON "document_flag" USING btree ("org_id","inbox_item_id","kind") WHERE "document_flag"."status" = 'open';--> statement-breakpoint
CREATE POLICY "org_isolation" ON "inbox_item" AS PERMISSIVE FOR ALL TO public USING ("inbox_item"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("inbox_item"."org_id" = current_setting('app.org_id')::uuid);