-- Hand edits: ON DELETE SET NULL of payment_contact_fk and inbound_document_document_fk names its column
-- (PostgreSQL 15 or later), so org_id stays set. Everything else is as generated.
CREATE TABLE "contact_identifier" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"scheme" varchar(40) NOT NULL,
	"value" varchar(50) NOT NULL,
	"country_code" char(2),
	"authority" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_identifier_scheme_valid" CHECK ("contact_identifier"."scheme" ~ '^(vat|tin|icd:[0-9]{4}|[a-z]{2}:[a-z_]{2,20})$'),
	CONSTRAINT "contact_identifier_value_not_blank" CHECK (btrim("contact_identifier"."value") <> ''),
	CONSTRAINT "contact_identifier_country_valid" CHECK ("contact_identifier"."country_code" IS NULL OR "contact_identifier"."country_code" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
ALTER TABLE "contact_identifier" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_attachment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"provenance" varchar(20) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_attachment_provenance_valid" CHECK ("document_attachment"."provenance" in ('manual','original','fetched'))
);
--> statement-breakpoint
ALTER TABLE "document_attachment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" char(64) NOT NULL,
	"mime_type" varchar(100) NOT NULL,
	"size" integer NOT NULL,
	"original_name" varchar(255) NOT NULL,
	"extraction_state" varchar(20),
	"extracted_data" jsonb,
	"ai_confidence" numeric(3, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "file_sha256_valid" CHECK ("file"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "file_text_not_blank" CHECK (btrim("file"."storage_key") <> '' AND btrim("file"."mime_type") <> '' AND btrim("file"."original_name") <> ''),
	CONSTRAINT "file_size_nonneg" CHECK ("file"."size" >= 0),
	CONSTRAINT "file_ai_confidence_range" CHECK ("file"."ai_confidence" IS NULL OR ("file"."ai_confidence" >= 0 AND "file"."ai_confidence" <= 1))
);
--> statement-breakpoint
ALTER TABLE "file" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "fiscal_period" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_period_range_valid" CHECK ("fiscal_period"."ends_on" >= "fiscal_period"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "fiscal_period" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_allocation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"amount" numeric(15, 2) NOT NULL,
	CONSTRAINT "payment_allocation_amount_positive" CHECK ("payment_allocation"."amount" > 0 AND "payment_allocation"."amount" <> 'NaN')
);
--> statement-breakpoint
ALTER TABLE "payment_allocation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"paid_on" date NOT NULL,
	"amount" numeric(15, 2) NOT NULL,
	"currency_code" char(3) NOT NULL,
	"exchange_rate" numeric(18, 8) NOT NULL,
	"means_code" varchar(3),
	"reference" varchar(140),
	"contact_id" uuid,
	"notes" text,
	"voided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "payment_direction_valid" CHECK ("payment"."direction" in ('in','out')),
	CONSTRAINT "payment_amount_positive" CHECK ("payment"."amount" > 0 AND "payment"."amount" <> 'NaN'),
	CONSTRAINT "payment_exchange_rate_positive" CHECK ("payment"."exchange_rate" > 0 AND "payment"."exchange_rate" <> 'NaN'),
	CONSTRAINT "payment_currency_valid" CHECK ("payment"."currency_code" ~ '^[A-Z]{3}$'),
	CONSTRAINT "payment_reference_not_blank" CHECK ("payment"."reference" IS NULL OR btrim("payment"."reference") <> '')
);
--> statement-breakpoint
ALTER TABLE "payment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "country_integration_submission" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "document_flag" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "document_flag" ADD COLUMN "related_document_id" uuid;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "contact_identifier" ADD CONSTRAINT "contact_identifier_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_identifier" ADD CONSTRAINT "contact_identifier_contact_fk" FOREIGN KEY ("org_id","contact_id") REFERENCES "public"."contact"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_attachment" ADD CONSTRAINT "document_attachment_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_attachment" ADD CONSTRAINT "document_attachment_document_fk" FOREIGN KEY ("org_id","document_id") REFERENCES "public"."document"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_attachment" ADD CONSTRAINT "document_attachment_file_fk" FOREIGN KEY ("org_id","file_id") REFERENCES "public"."file"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_period" ADD CONSTRAINT "fiscal_period_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_period" ADD CONSTRAINT "fiscal_period_closed_by_user_id_user_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_payment_fk" FOREIGN KEY ("org_id","payment_id") REFERENCES "public"."payment"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_document_fk" FOREIGN KEY ("org_id","document_id") REFERENCES "public"."document"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_contact_fk" FOREIGN KEY ("org_id","contact_id") REFERENCES "public"."contact"("org_id","id") ON DELETE set null ("contact_id") ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_identifier_org_id_id_idx" ON "contact_identifier" USING btree ("org_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_identifier_unique_idx" ON "contact_identifier" USING btree ("contact_id","scheme");--> statement-breakpoint
CREATE INDEX "contact_identifier_contact_idx" ON "contact_identifier" USING btree ("org_id","contact_id");--> statement-breakpoint
CREATE INDEX "contact_identifier_lookup_idx" ON "contact_identifier" USING btree ("org_id","scheme","value");--> statement-breakpoint
CREATE UNIQUE INDEX "document_attachment_org_id_id_idx" ON "document_attachment" USING btree ("org_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_attachment_unique_idx" ON "document_attachment" USING btree ("document_id","file_id");--> statement-breakpoint
CREATE INDEX "document_attachment_document_idx" ON "document_attachment" USING btree ("org_id","document_id");--> statement-breakpoint
CREATE INDEX "document_attachment_file_idx" ON "document_attachment" USING btree ("org_id","file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "file_storage_key_idx" ON "file" USING btree ("storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "file_org_sha256_idx" ON "file" USING btree ("org_id","sha256");--> statement-breakpoint
CREATE INDEX "file_org_idx" ON "file" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_period_org_starts_on_idx" ON "fiscal_period" USING btree ("org_id","starts_on");--> statement-breakpoint
CREATE INDEX "fiscal_period_org_idx" ON "fiscal_period" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_allocation_org_id_id_idx" ON "payment_allocation" USING btree ("org_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_allocation_unique_idx" ON "payment_allocation" USING btree ("payment_id","document_id");--> statement-breakpoint
CREATE INDEX "payment_allocation_payment_idx" ON "payment_allocation" USING btree ("org_id","payment_id");--> statement-breakpoint
CREATE INDEX "payment_allocation_document_idx" ON "payment_allocation" USING btree ("org_id","document_id");--> statement-breakpoint
CREATE INDEX "payment_org_contact_idx" ON "payment" USING btree ("org_id","contact_id");--> statement-breakpoint
CREATE INDEX "payment_org_paid_on_idx" ON "payment" USING btree ("org_id","paid_on");--> statement-breakpoint
ALTER TABLE "country_integration_submission" ADD CONSTRAINT "country_integration_submission_document_fk" FOREIGN KEY ("org_id","document_id") REFERENCES "public"."document"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_document_fk" FOREIGN KEY ("org_id","document_id") REFERENCES "public"."document"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_related_document_fk" FOREIGN KEY ("org_id","related_document_id") REFERENCES "public"."document"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD CONSTRAINT "inbound_document_document_fk" FOREIGN KEY ("org_id","document_id") REFERENCES "public"."document"("org_id","id") ON DELETE set null ("document_id") ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "country_integration_submission_document_idx" ON "country_integration_submission" USING btree ("org_id","document_id");--> statement-breakpoint
CREATE INDEX "document_flag_document_idx" ON "document_flag" USING btree ("org_id","document_id");--> statement-breakpoint
CREATE INDEX "document_flag_related_document_idx" ON "document_flag" USING btree ("org_id","related_document_id");--> statement-breakpoint
CREATE INDEX "inbound_document_document_idx" ON "inbound_document" USING btree ("org_id","document_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "contact_identifier" AS PERMISSIVE FOR ALL TO public USING ("contact_identifier"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("contact_identifier"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_attachment" AS PERMISSIVE FOR ALL TO public USING ("document_attachment"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("document_attachment"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "file" AS PERMISSIVE FOR ALL TO public USING ("file"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("file"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "fiscal_period" AS PERMISSIVE FOR ALL TO public USING ("fiscal_period"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("fiscal_period"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payment_allocation" AS PERMISSIVE FOR ALL TO public USING ("payment_allocation"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("payment_allocation"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "payment" AS PERMISSIVE FOR ALL TO public USING ("payment"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("payment"."org_id" = current_setting('app.org_id')::uuid);