-- Hand edits to the generated file (drizzle-kit has no syntax for the first, and orders the second wrong):
-- 1. document_line_product_fk reads ON DELETE set null ("product_id"), so a deleted product keeps org_id.
-- 2. The (org_id, id) unique constraints on contact, expense_category and product come before the
--    first foreign key, which needs them. The generated file puts them last.
-- Nothing else differs from `pnpm db:generate`.
CREATE TABLE "document_line_tax" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"tax_type" text NOT NULL,
	"category_code" varchar(10),
	"rate" numeric(7, 4),
	"base_amount" numeric(15, 2) NOT NULL,
	"amount" numeric(15, 2) NOT NULL,
	"exemption_reason_code" varchar(30),
	"exemption_reason_text" text,
	"tax_rate_id" uuid,
	CONSTRAINT "document_line_tax_type_valid" CHECK ("document_line_tax"."tax_type" in ('vat','withholding','stamp_duty','fee','other')),
	CONSTRAINT "document_line_tax_amount_nonneg" CHECK ("document_line_tax"."amount" >= 0),
	CONSTRAINT "document_line_tax_finite" CHECK ("document_line_tax"."rate" <> 'NaN' AND "document_line_tax"."base_amount" <> 'NaN' AND "document_line_tax"."amount" <> 'NaN'),
	CONSTRAINT "document_line_tax_vat_category" CHECK ("document_line_tax"."tax_type" <> 'vat' or coalesce("document_line_tax"."category_code" in ('S','Z','E','AE','K','G','O','L','M'), false)),
	CONSTRAINT "document_line_tax_vat_s" CHECK ("document_line_tax"."tax_type" <> 'vat' or "document_line_tax"."category_code" <> 'S' or (coalesce("document_line_tax"."rate" > 0, false) and ("document_line_tax"."exemption_reason_code" is null and "document_line_tax"."exemption_reason_text" is null))),
	CONSTRAINT "document_line_tax_vat_z" CHECK ("document_line_tax"."tax_type" <> 'vat' or "document_line_tax"."category_code" <> 'Z' or (coalesce("document_line_tax"."rate" = 0, false) and "document_line_tax"."amount" = 0 and ("document_line_tax"."exemption_reason_code" is null and "document_line_tax"."exemption_reason_text" is null))),
	CONSTRAINT "document_line_tax_vat_exempt" CHECK ("document_line_tax"."tax_type" <> 'vat' or "document_line_tax"."category_code" not in ('E','AE','K','G') or (coalesce("document_line_tax"."rate" = 0, false) and "document_line_tax"."amount" = 0 and (nullif(btrim("document_line_tax"."exemption_reason_code"), '') is not null or nullif(btrim("document_line_tax"."exemption_reason_text"), '') is not null))),
	CONSTRAINT "document_line_tax_vat_o" CHECK ("document_line_tax"."tax_type" <> 'vat' or "document_line_tax"."category_code" <> 'O' or ("document_line_tax"."rate" is null and "document_line_tax"."amount" = 0 and (nullif(btrim("document_line_tax"."exemption_reason_code"), '') is not null or nullif(btrim("document_line_tax"."exemption_reason_text"), '') is not null))),
	CONSTRAINT "document_line_tax_vat_lm" CHECK ("document_line_tax"."tax_type" <> 'vat' or "document_line_tax"."category_code" not in ('L','M') or (coalesce("document_line_tax"."rate" >= 0, false) and ("document_line_tax"."exemption_reason_code" is null and "document_line_tax"."exemption_reason_text" is null)))
);
--> statement-breakpoint
ALTER TABLE "document_line_tax" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"product_id" uuid,
	"name" varchar(255) NOT NULL,
	"description" text,
	"quantity" numeric(15, 4) NOT NULL,
	"unit_code" varchar(3),
	"unit_price" numeric(19, 6) NOT NULL,
	"net_amount" numeric(15, 2) NOT NULL,
	CONSTRAINT "document_line_org_document_id_key" UNIQUE("org_id","document_id","id"),
	CONSTRAINT "document_line_finite" CHECK ("document_line"."quantity" <> 'NaN' AND "document_line"."unit_price" <> 'NaN' AND "document_line"."net_amount" <> 'NaN'),
	CONSTRAINT "document_line_quantity_positive" CHECK ("document_line"."quantity" > 0),
	CONSTRAINT "document_line_unit_price_nonneg" CHECK ("document_line"."unit_price" >= 0),
	CONSTRAINT "document_line_unit_code_valid" CHECK ("document_line"."unit_code" is null or "document_line"."unit_code" in ('C62','HUR','DAY','E48','MON','KGM','LTR','MTR','KMT','MTK'))
);
--> statement-breakpoint
ALTER TABLE "document_line" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"from_document_id" uuid NOT NULL,
	"to_document_id" uuid NOT NULL,
	"type" text NOT NULL,
	"amount" numeric(15, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_link_type_valid" CHECK ("document_link"."type" in ('credits','debits','converted_from')),
	CONSTRAINT "document_link_amount_valid" CHECK ("document_link"."amount" IS NULL OR ("document_link"."type" = 'credits' AND "document_link"."amount" > 0 AND "document_link"."amount" <> 'NaN')),
	CONSTRAINT "document_link_not_self" CHECK ("document_link"."from_document_id" <> "document_link"."to_document_id")
);
--> statement-breakpoint
ALTER TABLE "document_link" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"prefix" varchar(20) NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	"digit_count" integer DEFAULT 4 NOT NULL,
	"include_year" boolean DEFAULT false NOT NULL,
	"pattern" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_series_org_id_kind_key" UNIQUE("org_id","id","kind"),
	CONSTRAINT "document_series_kind_valid" CHECK (kind IN ('invoice', 'credit_note', 'debit_note', 'proforma', 'quote')),
	CONSTRAINT "document_series_next_number_positive" CHECK ("document_series"."next_number" >= 1),
	CONSTRAINT "document_series_digit_count_range" CHECK ("document_series"."digit_count" between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "document_series" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"direction" text NOT NULL,
	"type_code" varchar(3),
	"origin" text NOT NULL,
	"integration" varchar(50),
	"issuer" text NOT NULL,
	"status" text NOT NULL,
	"series_id" uuid,
	"number" varchar(100),
	"contact_id" uuid,
	"counterparty_name" varchar(255),
	"counterparty_tax_id" varchar(50),
	"counterparty_country" char(2),
	"counterparty_details" jsonb,
	"issue_date" date NOT NULL,
	"due_date" date,
	"valid_until" date,
	"category_id" uuid,
	"currency_code" char(3) NOT NULL,
	"exchange_rate" numeric(18, 8) NOT NULL,
	"prices_include_tax" boolean DEFAULT false NOT NULL,
	"line_net_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"tax_exclusive_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"vat_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"tax_inclusive_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"withholding_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"other_tax_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"payable_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"paid_total" numeric(15, 2) DEFAULT '0.00' NOT NULL,
	"notes" text,
	"terms" text,
	"internal_notes" text,
	"reason" text,
	"reason_note" text,
	"sent_at" timestamp with time zone,
	"issued_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"deleted_at" timestamp with time zone,
	"import_idempotency_key" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_org_id_id_idx" UNIQUE("org_id","id"),
	CONSTRAINT "document_kind_valid" CHECK (kind IN ('invoice', 'credit_note', 'debit_note', 'proforma', 'quote', 'bill', 'supplier_credit')),
	CONSTRAINT "document_direction_matches_kind" CHECK (direction = CASE WHEN kind IN ('bill', 'supplier_credit') THEN 'purchase' ELSE 'sale' END),
	CONSTRAINT "document_status_valid" CHECK (CASE kind WHEN 'invoice' THEN status IN ('draft', 'issued', 'void') WHEN 'credit_note' THEN status IN ('draft', 'issued', 'void') WHEN 'debit_note' THEN status IN ('draft', 'issued', 'void') WHEN 'proforma' THEN status IN ('draft', 'issued', 'converted', 'void') WHEN 'quote' THEN status IN ('draft', 'sent', 'accepted', 'rejected', 'converted') WHEN 'bill' THEN status IN ('booked', 'void') WHEN 'supplier_credit' THEN status IN ('booked', 'void') ELSE false END),
	CONSTRAINT "document_origin_valid" CHECK ("document"."origin" IN ('manual', 'import', 'integration', 'mailbox')),
	CONSTRAINT "document_origin_integration" CHECK (("document"."origin" = 'integration') = ("document"."integration" IS NOT NULL)),
	CONSTRAINT "document_issuer_valid" CHECK ("document"."issuer" IN ('opentab', 'external')),
	CONSTRAINT "document_issuer_origin" CHECK ("document"."issuer" = 'external' OR "document"."origin" IN ('manual', 'import')),
	CONSTRAINT "document_series_issuer" CHECK ("document"."issuer" = 'opentab' OR "document"."series_id" IS NULL),
	CONSTRAINT "document_exchange_rate_positive" CHECK ("document"."exchange_rate" > 0),
	CONSTRAINT "document_finite" CHECK ("document"."exchange_rate" <> 'NaN' AND "document"."line_net_total" <> 'NaN' AND "document"."tax_exclusive_total" <> 'NaN' AND "document"."vat_total" <> 'NaN' AND "document"."tax_inclusive_total" <> 'NaN' AND "document"."withholding_total" <> 'NaN' AND "document"."other_tax_total" <> 'NaN' AND "document"."payable_total" <> 'NaN' AND "document"."paid_total" <> 'NaN'),
	CONSTRAINT "document_number_not_blank" CHECK ("document"."number" IS NULL OR btrim("document"."number") <> ''),
	CONSTRAINT "document_currency_format" CHECK ("document"."currency_code"::text ~ '^[A-Z]{3}$'),
	CONSTRAINT "document_totals_nonneg" CHECK ("document"."line_net_total" >= 0 AND "document"."tax_exclusive_total" >= 0 AND "document"."vat_total" >= 0 AND "document"."tax_inclusive_total" >= 0 AND "document"."withholding_total" >= 0 AND "document"."other_tax_total" >= 0 AND "document"."payable_total" >= 0 AND "document"."paid_total" >= 0),
	CONSTRAINT "document_tax_inclusive_sum" CHECK ("document"."tax_inclusive_total" = "document"."tax_exclusive_total" + "document"."vat_total"),
	CONSTRAINT "document_payable_sum" CHECK ("document"."payable_total" = "document"."tax_inclusive_total" + "document"."other_tax_total" - "document"."withholding_total"),
	CONSTRAINT "document_paid_within_payable" CHECK ("document"."paid_total" <= "document"."payable_total"),
	CONSTRAINT "document_reason_valid" CHECK ("document"."reason" IS NULL OR "document"."reason" IN ('return', 'correction', 'discount', 'other')),
	CONSTRAINT "document_deleted_draft_only" CHECK ("document"."deleted_at" IS NULL OR "document"."status" = 'draft'),
	CONSTRAINT "document_invoice_shape" CHECK (kind <> 'invoice' OR (type_code = '380' AND valid_until IS NULL AND (number IS NOT NULL OR status = 'draft') AND reason IS NULL AND reason_note IS NULL AND category_id IS NULL AND (issuer = 'external' OR contact_id IS NOT NULL))),
	CONSTRAINT "document_credit_note_shape" CHECK (kind <> 'credit_note' OR (type_code = '381' AND due_date IS NULL AND valid_until IS NULL AND (number IS NOT NULL OR status = 'draft') AND reason IS NOT NULL AND category_id IS NULL AND (issuer = 'external' OR contact_id IS NOT NULL))),
	CONSTRAINT "document_debit_note_shape" CHECK (kind <> 'debit_note' OR (type_code = '383' AND valid_until IS NULL AND (number IS NOT NULL OR status = 'draft') AND reason IS NULL AND reason_note IS NULL AND category_id IS NULL AND (issuer = 'external' OR contact_id IS NOT NULL))),
	CONSTRAINT "document_proforma_shape" CHECK (kind <> 'proforma' OR (type_code = '325' AND due_date IS NULL AND (number IS NOT NULL OR status = 'draft') AND reason IS NULL AND reason_note IS NULL AND category_id IS NULL AND (issuer = 'external' OR contact_id IS NOT NULL))),
	CONSTRAINT "document_quote_shape" CHECK (kind <> 'quote' OR (type_code IS NULL AND due_date IS NULL AND valid_until IS NOT NULL AND number IS NOT NULL AND reason IS NULL AND reason_note IS NULL AND category_id IS NULL AND (issuer = 'external' OR contact_id IS NOT NULL))),
	CONSTRAINT "document_bill_shape" CHECK (kind <> 'bill' OR (type_code = '380' AND valid_until IS NULL AND reason IS NULL AND reason_note IS NULL AND issuer = 'external')),
	CONSTRAINT "document_supplier_credit_shape" CHECK (kind <> 'supplier_credit' OR (type_code = '381' AND due_date IS NULL AND valid_until IS NULL AND issuer = 'external'))
);
--> statement-breakpoint
ALTER TABLE "document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tax_rate" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"country_code" char(2) NOT NULL,
	"tax_type" text NOT NULL,
	"category_code" varchar(10) NOT NULL,
	"rate" numeric(7, 4),
	"valid_from" date NOT NULL,
	"valid_to" date,
	"source_url" text NOT NULL,
	"reviewed_on" date NOT NULL,
	"label_key" varchar(60) NOT NULL,
	CONSTRAINT "tax_rate_unique_idx" UNIQUE NULLS NOT DISTINCT("country_code","tax_type","category_code","rate","valid_from"),
	CONSTRAINT "tax_rate_finite" CHECK ("tax_rate"."rate" <> 'NaN'),
	CONSTRAINT "tax_rate_type_valid" CHECK ("tax_rate"."tax_type" in ('vat','withholding','stamp_duty','fee','other')),
	CONSTRAINT "tax_rate_valid_range" CHECK ("tax_rate"."valid_to" is null or "tax_rate"."valid_to" >= "tax_rate"."valid_from"),
	CONSTRAINT "tax_rate_rate_range" CHECK ("tax_rate"."rate" is null or "tax_rate"."rate" >= 0)
);
--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_org_id_id_idx" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "expense_category" ADD CONSTRAINT "expense_category_org_id_id_idx" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_org_id_id_idx" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "document_line_tax" ADD CONSTRAINT "document_line_tax_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_line_tax" ADD CONSTRAINT "document_line_tax_tax_rate_id_tax_rate_id_fk" FOREIGN KEY ("tax_rate_id") REFERENCES "public"."tax_rate"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_line_tax" ADD CONSTRAINT "document_line_tax_line_fk" FOREIGN KEY ("org_id","document_id","line_id") REFERENCES "public"."document_line"("org_id","document_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_line" ADD CONSTRAINT "document_line_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_line" ADD CONSTRAINT "document_line_document_fk" FOREIGN KEY ("org_id","document_id") REFERENCES "public"."document"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_line" ADD CONSTRAINT "document_line_product_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."product"("org_id","id") ON DELETE set null ("product_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_link" ADD CONSTRAINT "document_link_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_link" ADD CONSTRAINT "document_link_from_fk" FOREIGN KEY ("org_id","from_document_id") REFERENCES "public"."document"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_link" ADD CONSTRAINT "document_link_to_fk" FOREIGN KEY ("org_id","to_document_id") REFERENCES "public"."document"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_series" ADD CONSTRAINT "document_series_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_series_fk" FOREIGN KEY ("org_id","series_id","kind") REFERENCES "public"."document_series"("org_id","id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_contact_fk" FOREIGN KEY ("org_id","contact_id") REFERENCES "public"."contact"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_category_fk" FOREIGN KEY ("org_id","category_id") REFERENCES "public"."expense_category"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_line_tax_line_idx" ON "document_line_tax" USING btree ("org_id","document_id","line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_line_tax_one_vat_idx" ON "document_line_tax" USING btree ("line_id") WHERE "document_line_tax"."tax_type" = 'vat';--> statement-breakpoint
CREATE INDEX "document_line_tax_rate_idx" ON "document_line_tax" USING btree ("tax_rate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_line_position_idx" ON "document_line" USING btree ("document_id","position");--> statement-breakpoint
CREATE INDEX "document_line_org_product_idx" ON "document_line" USING btree ("org_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_link_unique_idx" ON "document_link" USING btree ("from_document_id","to_document_id","type");--> statement-breakpoint
CREATE INDEX "document_link_org_idx" ON "document_link" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "document_link_to_idx" ON "document_link" USING btree ("to_document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_series_org_kind_prefix_idx" ON "document_series" USING btree ("org_id","kind","prefix");--> statement-breakpoint
CREATE UNIQUE INDEX "document_series_default_idx" ON "document_series" USING btree ("org_id","kind") WHERE "document_series"."is_default";--> statement-breakpoint
CREATE INDEX "document_org_kind_status_idx" ON "document" USING btree ("org_id","kind","status");--> statement-breakpoint
CREATE INDEX "document_org_direction_date_idx" ON "document" USING btree ("org_id","direction","issue_date");--> statement-breakpoint
CREATE INDEX "document_org_contact_idx" ON "document" USING btree ("org_id","contact_id");--> statement-breakpoint
CREATE INDEX "document_org_series_idx" ON "document" USING btree ("org_id","series_id");--> statement-breakpoint
CREATE INDEX "document_org_category_idx" ON "document" USING btree ("org_id","category_id");--> statement-breakpoint
CREATE INDEX "document_org_counterparty_tax_id_idx" ON "document" USING btree ("org_id","counterparty_tax_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_org_kind_number_idx" ON "document" USING btree ("org_id","kind","number") WHERE "document"."direction" = 'sale' AND "document"."number" IS NOT NULL AND NOT ("document"."issuer" = 'external' AND "document"."status" = 'void');--> statement-breakpoint
CREATE UNIQUE INDEX "document_import_idempotency_idx" ON "document" USING btree ("org_id","import_idempotency_key") WHERE "document"."import_idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_line_tax" AS PERMISSIVE FOR ALL TO public USING ("document_line_tax"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("document_line_tax"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_line" AS PERMISSIVE FOR ALL TO public USING ("document_line"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("document_line"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_link" AS PERMISSIVE FOR ALL TO public USING ("document_link"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("document_link"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_series" AS PERMISSIVE FOR ALL TO public USING ("document_series"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("document_series"."org_id" = current_setting('app.org_id')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document" AS PERMISSIVE FOR ALL TO public USING ("document"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("document"."org_id" = current_setting('app.org_id')::uuid);