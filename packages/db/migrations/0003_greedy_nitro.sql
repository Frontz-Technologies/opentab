CREATE TABLE "connector_sync_state" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"connector" varchar(100) NOT NULL,
	"cursor_json" jsonb,
	"last_started_at" timestamp,
	"last_success_at" timestamp,
	"last_error" text,
	"last_counts_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_flag" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" varchar(50) NOT NULL,
	"invoice_id" uuid,
	"expense_id" uuid,
	"inbound_document_id" uuid,
	"detail_json" jsonb,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoice_attachment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"inbound_document_id" uuid,
	"file_path" text NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"mime_type" varchar(100) NOT NULL,
	"file_size" integer NOT NULL,
	"file_hash" varchar(64) NOT NULL,
	"provenance" varchar(20) DEFAULT 'manual' NOT NULL,
	"uploaded_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inbound_document" ALTER COLUMN "external_ref" SET DATA TYPE varchar(255);--> statement-breakpoint
ALTER TABLE "expense_attachment" ADD COLUMN "inbound_document_id" uuid;--> statement-breakpoint
ALTER TABLE "expense_attachment" ADD COLUMN "provenance" varchar(20) DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "source" varchar(30) DEFAULT 'mydata_received' NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "content_sha256" varchar(64);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "file_path" text;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "file_name" varchar(255);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "mime_type" varchar(100);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "file_size" integer;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "fetched_at" timestamp;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "link_method" varchar(30);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "ignore_reason" text;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "origin" varchar(20) DEFAULT 'opentab' NOT NULL;--> statement-breakpoint
ALTER TABLE "connector_sync_state" ADD CONSTRAINT "connector_sync_state_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_expense_id_expense_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expense"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_inbound_document_id_inbound_document_id_fk" FOREIGN KEY ("inbound_document_id") REFERENCES "public"."inbound_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_attachment" ADD CONSTRAINT "invoice_attachment_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_attachment" ADD CONSTRAINT "invoice_attachment_inbound_document_id_inbound_document_id_fk" FOREIGN KEY ("inbound_document_id") REFERENCES "public"."inbound_document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connector_sync_state_org_connector_idx" ON "connector_sync_state" USING btree ("org_id","connector");--> statement-breakpoint
CREATE INDEX "document_flag_org_status_idx" ON "document_flag" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "invoice_attachment_invoice_id_idx" ON "invoice_attachment" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "invoice_attachment_hash_idx" ON "invoice_attachment" USING btree ("file_hash");--> statement-breakpoint
ALTER TABLE "expense_attachment" ADD CONSTRAINT "expense_attachment_inbound_document_id_inbound_document_id_fk" FOREIGN KEY ("inbound_document_id") REFERENCES "public"."inbound_document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_document_org_source_ref_idx" ON "inbound_document" USING btree ("org_id","source","external_ref");--> statement-breakpoint
CREATE INDEX "inbound_document_org_sha256_idx" ON "inbound_document" USING btree ("org_id","content_sha256");