CREATE TYPE "public"."contact_classification" AS ENUM('individual', 'business', 'government');--> statement-breakpoint
CREATE TYPE "public"."contact_type" AS ENUM('client', 'supplier', 'both');--> statement-breakpoint
CREATE TYPE "public"."expense_group_type" AS ENUM('operating_expense', 'purchase', 'asset', 'other');--> statement-breakpoint
CREATE TYPE "public"."org_role" AS ENUM('owner', 'admin', 'member', 'accountant');--> statement-breakpoint
CREATE TYPE "public"."tax_category" AS ENUM('standard', 'reduced', 'super_reduced', 'zero_rated', 'exempt', 'reverse_charge');--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"id_token" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "accountant_package" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period" varchar(7) NOT NULL,
	"status" varchar(20) DEFAULT 'building' NOT NULL,
	"file_path" text,
	"file_size" bigint,
	"entry_count" integer,
	"missing_count" integer,
	"share_token_hash" varchar(64),
	"share_password_hash" text,
	"share_max_downloads" integer,
	"share_expires_at" timestamp,
	"share_revoked_at" timestamp,
	"share_access_count" integer DEFAULT 0 NOT NULL,
	"share_failed_attempts" integer DEFAULT 0 NOT NULL,
	"share_locked_until" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp,
	CONSTRAINT "accountant_package_share_secrets_check" CHECK (("accountant_package"."share_token_hash" IS NULL) = ("accountant_package"."share_password_hash" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "accountant_package" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"user_id" text,
	"type" text NOT NULL,
	"payload" jsonb,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "activities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_chat_thread" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"messages_json" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_chat_thread" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"api_key_encrypted" text,
	"api_key_iv" varchar(32),
	"api_key_last4" varchar(4),
	"base_url" text,
	"chat_model" text,
	"extraction_model" text,
	"receipt_extraction_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"feature" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"key_source" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"cached_input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"reasoning_tokens" integer DEFAULT 0 NOT NULL,
	"cost_micros" bigint,
	"status" text NOT NULL,
	"thread_id" uuid,
	CONSTRAINT "ai_usage_feature_check" CHECK ("ai_usage"."feature" in ('chat', 'extraction', 'import_match', 'connection_test')),
	CONSTRAINT "ai_usage_key_source_check" CHECK ("ai_usage"."key_source" in ('deployment', 'org')),
	CONSTRAINT "ai_usage_status_check" CHECK ("ai_usage"."status" in ('ok', 'error', 'aborted'))
);
--> statement-breakpoint
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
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
ALTER TABLE "connector_sync_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "contact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"type" "contact_type" DEFAULT 'client' NOT NULL,
	"classification" "contact_classification" DEFAULT 'business' NOT NULL,
	"company" varchar(255),
	"first_name" varchar(255),
	"last_name" varchar(255),
	"display_name" varchar(255) NOT NULL,
	"email" varchar(255),
	"phone" varchar(50),
	"vat_number" varchar(50),
	"vat_validated" boolean DEFAULT false NOT NULL,
	"country_code" varchar(2),
	"tax_office" varchar(255),
	"ar_gemi" varchar(20),
	"address_line1" varchar(255),
	"address_line2" varchar(255),
	"city" varchar(100),
	"postal_code" varchar(20),
	"region" varchar(100),
	"default_currency" varchar(3),
	"default_language" varchar(5),
	"default_payment_terms" integer,
	"notes" text,
	"import_idempotency_key" varchar(64),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "country_integration_credential" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"country_code" varchar(2) NOT NULL,
	"kind" varchar(50) NOT NULL,
	"config_json" jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_validated_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "country_integration_credential" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "country_integration_submission" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"country_code" varchar(2) NOT NULL,
	"kind" varchar(50) NOT NULL,
	"invoice_id" uuid,
	"credit_note_id" uuid,
	"status" integer DEFAULT 1 NOT NULL,
	"external_id" varchar(100),
	"qr_url" text,
	"request_json" jsonb,
	"response_json" jsonb,
	"error_code" varchar(50),
	"error_message" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp,
	"submitted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "country_integration_submission" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "credit_note_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"credit_note_id" uuid NOT NULL,
	"product_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"quantity" numeric(12, 4) DEFAULT '1' NOT NULL,
	"unit_price" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"unit" varchar(50),
	"tax_category" varchar(50) DEFAULT 'standard' NOT NULL,
	"tax_rate" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"line_total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_note" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"credit_note_number" varchar(50),
	"invoice_id" uuid,
	"status" integer DEFAULT 1 NOT NULL,
	"issue_date" date NOT NULL,
	"currency_code" varchar(3) DEFAULT 'EUR' NOT NULL,
	"exchange_rate" numeric(12, 6) DEFAULT '1.000000' NOT NULL,
	"subtotal" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"uses_inclusive_tax" boolean DEFAULT false NOT NULL,
	"contact_name" varchar(255) NOT NULL,
	"contact_email" varchar(255),
	"contact_vat_number" varchar(50),
	"contact_address" text,
	"reason" text NOT NULL,
	"reason_note" text,
	"notes" text,
	"terms" text,
	"sent_at" timestamp,
	"origin" varchar(20) DEFAULT 'opentab' NOT NULL,
	"import_idempotency_key" varchar(64),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credit_note" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "document_flag" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" varchar(50) NOT NULL,
	"invoice_id" uuid,
	"expense_id" uuid,
	"related_expense_id" uuid,
	"credit_note_id" uuid,
	"inbound_document_id" uuid,
	"detail_json" jsonb,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_flag" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_attachment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expense_id" uuid NOT NULL,
	"file_path" text NOT NULL,
	"file_name" varchar(255) NOT NULL,
	"mime_type" varchar(100) NOT NULL,
	"file_size" integer NOT NULL,
	"file_hash" varchar(64) NOT NULL,
	"ai_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"extracted_data" jsonb,
	"ai_confidence" numeric(3, 2),
	"inbound_document_id" uuid,
	"provenance" varchar(20) DEFAULT 'manual' NOT NULL,
	"uploaded_at" timestamp DEFAULT now() NOT NULL,
	"ai_processed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "expense_category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"group_code" varchar(30) NOT NULL,
	"code" varchar(50) NOT NULL,
	"name" varchar(255) NOT NULL,
	"color" varchar(7),
	"icon" varchar(50),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expense_category" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "expense_group" (
	"code" varchar(30) PRIMARY KEY NOT NULL,
	"name_en" varchar(100) NOT NULL,
	"name_es" varchar(100),
	"name_el" varchar(100),
	"name_de" varchar(100),
	"description_en" text,
	"icon" varchar(50),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"type" "expense_group_type" DEFAULT 'operating_expense' NOT NULL,
	"type_color" varchar(7),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expense_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"quantity" numeric(12, 4) DEFAULT '1' NOT NULL,
	"unit_price" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"tax_rate" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"line_total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"contact_id" uuid,
	"category_id" uuid,
	"expense_number" varchar(50) NOT NULL,
	"supplier_invoice_number" varchar(100),
	"expense_date" date NOT NULL,
	"payment_date" date,
	"currency_code" varchar(3) DEFAULT 'EUR' NOT NULL,
	"exchange_rate" numeric(12, 6) DEFAULT '1.000000' NOT NULL,
	"subtotal" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"uses_inclusive_tax" boolean DEFAULT false NOT NULL,
	"contact_name" varchar(255),
	"contact_vat_number" varchar(50),
	"description" text,
	"notes" text,
	"source" varchar(20) DEFAULT 'manual' NOT NULL,
	"import_idempotency_key" varchar(64),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "expense" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "fx_rate_cache" (
	"date" date NOT NULL,
	"from_currency" varchar(3) NOT NULL,
	"to_currency" varchar(3) NOT NULL,
	"rate" numeric(18, 9) NOT NULL,
	"source" varchar(64) NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_rate_cache_date_from_currency_to_currency_pk" PRIMARY KEY("date","from_currency","to_currency")
);
--> statement-breakpoint
CREATE TABLE "inbound_document" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"country_code" varchar(2) NOT NULL,
	"kind" varchar(50) NOT NULL,
	"counterparty_tax_id" varchar(50),
	"counterparty_name" varchar(255),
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
	"status" integer DEFAULT 1 NOT NULL,
	"matched_expense_id" uuid,
	"matched_invoice_id" uuid,
	"matched_credit_note_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_document_direction_check" CHECK ("inbound_document"."direction" IN ('purchase', 'sale'))
);
--> statement-breakpoint
ALTER TABLE "inbound_document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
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
CREATE TABLE "invoice_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"product_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"quantity" numeric(12, 4) DEFAULT '1' NOT NULL,
	"unit_price" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"unit" varchar(50),
	"tax_category" varchar(50) DEFAULT 'standard' NOT NULL,
	"tax_rate" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"line_total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invoice_number_sequence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"type" varchar(20) NOT NULL,
	"prefix" varchar(20) DEFAULT 'INV-' NOT NULL,
	"next_number" integer DEFAULT 1 NOT NULL,
	"digit_count" integer DEFAULT 4 NOT NULL,
	"include_year" boolean DEFAULT false NOT NULL,
	"pattern" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice_number_sequence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "invoice" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"invoice_number" varchar(50),
	"issue_date" date NOT NULL,
	"due_date" date,
	"currency_code" varchar(3) DEFAULT 'EUR' NOT NULL,
	"exchange_rate" numeric(12, 6) DEFAULT '1.000000' NOT NULL,
	"subtotal" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"amount_paid" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"balance" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"uses_inclusive_tax" boolean DEFAULT false NOT NULL,
	"contact_name" varchar(255) NOT NULL,
	"contact_email" varchar(255),
	"contact_vat_number" varchar(50),
	"contact_address" text,
	"notes" text,
	"terms" text,
	"internal_notes" text,
	"sent_at" timestamp,
	"paid_at" timestamp,
	"quote_id" uuid,
	"import_idempotency_key" varchar(64),
	"origin" varchar(20) DEFAULT 'opentab' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoice" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "job_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"queue" text NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_outbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "jwks" (
	"id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"expires_at" timestamp,
	"alg" text,
	"crv" text
);
--> statement-breakpoint
CREATE TABLE "mailbox_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"preset" varchar(30) NOT NULL,
	"host" varchar(255) NOT NULL,
	"port" integer NOT NULL,
	"security" varchar(10) DEFAULT 'tls' NOT NULL,
	"username" varchar(255) NOT NULL,
	"password_encrypted" text NOT NULL,
	"folder" varchar(255) DEFAULT 'INBOX' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"max_age_days" integer DEFAULT 60 NOT NULL,
	"last_tested_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mailbox_account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "oauth_access_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"refresh_id" text,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"revoked" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_access_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text,
	"client_discovery_id" text,
	"disabled" boolean DEFAULT false,
	"skip_consent" boolean,
	"enable_end_session" boolean,
	"subject_type" text,
	"scopes" text[],
	"client_credentials_scopes" text[] DEFAULT '{}',
	"user_id" text,
	"created_at" timestamp,
	"updated_at" timestamp,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"software_id" text,
	"software_version" text,
	"software_statement" text,
	"redirect_uris" text[] NOT NULL,
	"post_logout_redirect_uris" text[],
	"backchannel_logout_uri" text,
	"backchannel_logout_session_required" boolean,
	"token_endpoint_auth_method" text,
	"application_type" text,
	"jwks" text,
	"jwks_uri" text,
	"grant_types" text[],
	"response_types" text[],
	"require_pkce" boolean,
	"dpop_bound_access_tokens" boolean DEFAULT false,
	"reference_id" text,
	"metadata" jsonb,
	CONSTRAINT "oauth_client_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "oauth_client_assertion" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_client_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "oauth_consent" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text,
	"reference_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"scopes" text[] NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_refresh_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text NOT NULL,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp NOT NULL,
	"revoked" timestamp,
	"rotated_at" timestamp,
	"rotation_replay_response" text,
	"rotation_replay_expires_at" timestamp,
	"auth_time" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_refresh_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"access_token_ttl" integer,
	"refresh_token_ttl" integer,
	"signing_algorithm" text,
	"signing_key_id" text,
	"allowed_scopes" text[],
	"custom_claims" jsonb,
	"dpop_bound_access_tokens_required" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"created_at" timestamp,
	"updated_at" timestamp,
	"policy_version" integer DEFAULT 1,
	"metadata" jsonb,
	CONSTRAINT "oauth_resource_identifier_unique" UNIQUE("identifier")
);
--> statement-breakpoint
CREATE TABLE "org_membership" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"org_id" uuid NOT NULL,
	"role" "org_role" DEFAULT 'owner' NOT NULL,
	"invited_at" timestamp,
	"accepted_at" timestamp,
	CONSTRAINT "org_membership_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
ALTER TABLE "org_membership" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "organisation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"slug" varchar(100) NOT NULL,
	"tax_id" varchar(50),
	"tax_authority" varchar(255),
	"country_code" varchar(2),
	"default_currency" varchar(3) DEFAULT 'EUR' NOT NULL,
	"fiscal_year_start" integer DEFAULT 1 NOT NULL,
	"address_line1" varchar(255),
	"address_line2" varchar(255),
	"city" varchar(100),
	"postal_code" varchar(20),
	"region" varchar(100),
	"phone" varchar(50),
	"email" varchar(255),
	"logo_url" text,
	"tax_settings" jsonb,
	"setup_completed_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"vat_registered" boolean,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "organisation_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "organisation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"unit_price" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"unit" varchar(50) DEFAULT 'item' NOT NULL,
	"tax_category" "tax_category" DEFAULT 'standard' NOT NULL,
	"vat_rate" numeric(5, 2),
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "product" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "quote_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" uuid NOT NULL,
	"product_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"quantity" numeric(12, 4) DEFAULT '1' NOT NULL,
	"unit_price" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"unit" varchar(50),
	"tax_category" varchar(50) DEFAULT 'standard' NOT NULL,
	"tax_rate" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"line_total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quote" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"quote_number" varchar(50) NOT NULL,
	"issue_date" date NOT NULL,
	"valid_until" date,
	"invoice_id" uuid,
	"currency_code" varchar(3) DEFAULT 'EUR' NOT NULL,
	"exchange_rate" numeric(12, 6) DEFAULT '1.000000' NOT NULL,
	"subtotal" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"total" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"uses_inclusive_tax" boolean DEFAULT false NOT NULL,
	"contact_name" varchar(255) NOT NULL,
	"contact_email" varchar(255),
	"contact_vat_number" varchar(50),
	"contact_address" text,
	"notes" text,
	"terms" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quote" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"email" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"password_hash" text DEFAULT '' NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"locale" varchar(5) DEFAULT 'en' NOT NULL,
	"timezone" varchar(50) DEFAULT 'UTC' NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"locale" varchar(5) DEFAULT 'en' NOT NULL,
	"date_format" varchar(20) DEFAULT 'DD/MM/YYYY' NOT NULL,
	"number_format" varchar(10) DEFAULT 'eu' NOT NULL,
	"notify_invoice_paid" boolean DEFAULT true NOT NULL,
	"notify_expense_approved" boolean DEFAULT true NOT NULL,
	"theme" varchar(20) DEFAULT 'dark' NOT NULL,
	"density" varchar(20) DEFAULT 'comfortable' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accountant_package" ADD CONSTRAINT "accountant_package_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accountant_package" ADD CONSTRAINT "accountant_package_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_chat_thread" ADD CONSTRAINT "ai_chat_thread_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_chat_thread" ADD CONSTRAINT "ai_chat_thread_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_sync_state" ADD CONSTRAINT "connector_sync_state_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_integration_credential" ADD CONSTRAINT "country_integration_credential_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_integration_submission" ADD CONSTRAINT "country_integration_submission_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_integration_submission" ADD CONSTRAINT "country_integration_submission_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "country_integration_submission" ADD CONSTRAINT "country_integration_submission_credit_note_id_credit_note_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."credit_note"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note_item" ADD CONSTRAINT "credit_note_item_credit_note_id_credit_note_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."credit_note"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note" ADD CONSTRAINT "credit_note_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note" ADD CONSTRAINT "credit_note_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_note" ADD CONSTRAINT "credit_note_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_expense_id_expense_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expense"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_related_expense_id_expense_id_fk" FOREIGN KEY ("related_expense_id") REFERENCES "public"."expense"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_credit_note_id_credit_note_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."credit_note"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_flag" ADD CONSTRAINT "document_flag_inbound_document_id_inbound_document_id_fk" FOREIGN KEY ("inbound_document_id") REFERENCES "public"."inbound_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_attachment" ADD CONSTRAINT "expense_attachment_expense_id_expense_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expense"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_attachment" ADD CONSTRAINT "expense_attachment_inbound_document_id_inbound_document_id_fk" FOREIGN KEY ("inbound_document_id") REFERENCES "public"."inbound_document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_category" ADD CONSTRAINT "expense_category_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_category" ADD CONSTRAINT "expense_category_group_code_expense_group_code_fk" FOREIGN KEY ("group_code") REFERENCES "public"."expense_group"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_item" ADD CONSTRAINT "expense_item_expense_id_expense_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expense"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense" ADD CONSTRAINT "expense_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense" ADD CONSTRAINT "expense_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense" ADD CONSTRAINT "expense_category_id_expense_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_category"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD CONSTRAINT "inbound_document_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD CONSTRAINT "inbound_document_matched_expense_id_expense_id_fk" FOREIGN KEY ("matched_expense_id") REFERENCES "public"."expense"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD CONSTRAINT "inbound_document_matched_invoice_id_invoice_id_fk" FOREIGN KEY ("matched_invoice_id") REFERENCES "public"."invoice"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_document" ADD CONSTRAINT "inbound_document_matched_credit_note_id_credit_note_id_fk" FOREIGN KEY ("matched_credit_note_id") REFERENCES "public"."credit_note"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_attachment" ADD CONSTRAINT "invoice_attachment_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_attachment" ADD CONSTRAINT "invoice_attachment_inbound_document_id_inbound_document_id_fk" FOREIGN KEY ("inbound_document_id") REFERENCES "public"."inbound_document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_item" ADD CONSTRAINT "invoice_item_invoice_id_invoice_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoice"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_number_sequence" ADD CONSTRAINT "invoice_number_sequence_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_outbox" ADD CONSTRAINT "job_outbox_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_account" ADD CONSTRAINT "mailbox_account_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_refresh_id_oauth_refresh_token_id_fk" FOREIGN KEY ("refresh_id") REFERENCES "public"."oauth_refresh_token"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client" ADD CONSTRAINT "oauth_client_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_resource_id_oauth_resource_identifier_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."oauth_resource"("identifier") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_membership" ADD CONSTRAINT "org_membership_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_membership" ADD CONSTRAINT "org_membership_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_item" ADD CONSTRAINT "quote_item_quote_id_quote_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quote"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote" ADD CONSTRAINT "quote_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accountant_package_org_period_idx" ON "accountant_package" USING btree ("org_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "accountant_package_share_token_hash_idx" ON "accountant_package" USING btree ("share_token_hash") WHERE "accountant_package"."share_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "accountant_package_building_idx" ON "accountant_package" USING btree ("org_id","period") WHERE "accountant_package"."status" = 'building';--> statement-breakpoint
CREATE INDEX "activities_entity_idx" ON "activities" USING btree ("entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "activities_org_idx" ON "activities" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_chat_thread_org_user_updated_idx" ON "ai_chat_thread" USING btree ("org_id","user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_settings_org_id_idx" ON "ai_settings" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "ai_usage_org_occurred_idx" ON "ai_usage" USING btree ("org_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "connector_sync_state_org_connector_idx" ON "connector_sync_state" USING btree ("org_id","connector");--> statement-breakpoint
CREATE INDEX "contact_org_id_idx" ON "contact" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "contact_org_type_idx" ON "contact" USING btree ("org_id","type");--> statement-breakpoint
CREATE INDEX "contact_org_vat_idx" ON "contact" USING btree ("org_id","vat_number");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_import_idempotency_idx" ON "contact" USING btree ("org_id","import_idempotency_key") WHERE "contact"."import_idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "country_integration_credential_org_kind_idx" ON "country_integration_credential" USING btree ("org_id","country_code","kind");--> statement-breakpoint
CREATE INDEX "country_integration_submission_org_status_idx" ON "country_integration_submission" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "country_integration_submission_invoice_idx" ON "country_integration_submission" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "country_integration_submission_credit_note_idx" ON "country_integration_submission" USING btree ("credit_note_id");--> statement-breakpoint
CREATE INDEX "country_integration_submission_kind_status_idx" ON "country_integration_submission" USING btree ("kind","status");--> statement-breakpoint
CREATE INDEX "country_integration_submission_external_id_idx" ON "country_integration_submission" USING btree ("external_id");--> statement-breakpoint
CREATE INDEX "credit_note_item_cn_id_idx" ON "credit_note_item" USING btree ("credit_note_id");--> statement-breakpoint
CREATE INDEX "credit_note_org_id_idx" ON "credit_note" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "credit_note_org_status_idx" ON "credit_note" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "credit_note_invoice_id_idx" ON "credit_note" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_note_org_number_idx" ON "credit_note" USING btree ("org_id","credit_note_number") WHERE NOT ("credit_note"."origin" = 'external' AND "credit_note"."status" = 4);--> statement-breakpoint
CREATE UNIQUE INDEX "credit_note_import_idempotency_idx" ON "credit_note" USING btree ("org_id","import_idempotency_key") WHERE "credit_note"."import_idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "document_flag_org_status_idx" ON "document_flag" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "document_flag_open_kind_idx" ON "document_flag" USING btree ("org_id","inbound_document_id","kind") WHERE "document_flag"."status" = 'open';--> statement-breakpoint
CREATE INDEX "expense_attachment_expense_id_idx" ON "expense_attachment" USING btree ("expense_id");--> statement-breakpoint
CREATE INDEX "expense_attachment_hash_idx" ON "expense_attachment" USING btree ("file_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_category_org_code_idx" ON "expense_category" USING btree ("org_id","code");--> statement-breakpoint
CREATE INDEX "expense_category_org_group_idx" ON "expense_category" USING btree ("org_id","group_code");--> statement-breakpoint
CREATE INDEX "expense_category_org_active_idx" ON "expense_category" USING btree ("org_id","active");--> statement-breakpoint
CREATE INDEX "expense_item_expense_id_idx" ON "expense_item" USING btree ("expense_id");--> statement-breakpoint
CREATE INDEX "expense_org_id_idx" ON "expense" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "expense_org_contact_idx" ON "expense" USING btree ("org_id","contact_id");--> statement-breakpoint
CREATE INDEX "expense_org_category_idx" ON "expense" USING btree ("org_id","category_id");--> statement-breakpoint
CREATE INDEX "expense_org_date_idx" ON "expense" USING btree ("org_id","expense_date");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_org_number_idx" ON "expense" USING btree ("org_id","expense_number");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_import_idempotency_idx" ON "expense" USING btree ("org_id","import_idempotency_key") WHERE "expense"."import_idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "inbound_document_org_status_idx" ON "inbound_document" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "inbound_document_matched_expense_idx" ON "inbound_document" USING btree ("matched_expense_id");--> statement-breakpoint
CREATE INDEX "inbound_document_external_ref_idx" ON "inbound_document" USING btree ("external_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_document_org_source_ref_idx" ON "inbound_document" USING btree ("org_id","source","external_ref");--> statement-breakpoint
CREATE INDEX "inbound_document_org_sha256_idx" ON "inbound_document" USING btree ("org_id","content_sha256");--> statement-breakpoint
CREATE INDEX "inbound_document_pdf_state_idx" ON "inbound_document" USING btree ("pdf_state","pdf_next_attempt_at");--> statement-breakpoint
CREATE INDEX "invoice_attachment_invoice_id_idx" ON "invoice_attachment" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "invoice_attachment_hash_idx" ON "invoice_attachment" USING btree ("file_hash");--> statement-breakpoint
CREATE INDEX "invoice_item_invoice_id_idx" ON "invoice_item" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_seq_org_type_idx" ON "invoice_number_sequence" USING btree ("org_id","type");--> statement-breakpoint
CREATE INDEX "invoice_org_id_idx" ON "invoice" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "invoice_org_status_idx" ON "invoice" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "invoice_org_contact_idx" ON "invoice" USING btree ("org_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_org_number_idx" ON "invoice" USING btree ("org_id","invoice_number");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_import_idempotency_idx" ON "invoice" USING btree ("org_id","import_idempotency_key") WHERE "invoice"."import_idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "job_outbox_due_idx" ON "job_outbox" USING btree ("next_attempt_at") WHERE "job_outbox"."failed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "job_outbox_org_idx" ON "job_outbox" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mailbox_account_org_idx" ON "mailbox_account" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "oauth_access_token_client_id_idx" ON "oauth_access_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_access_token_session_id_idx" ON "oauth_access_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauth_access_token_user_id_idx" ON "oauth_access_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_access_token_authorization_code_id_idx" ON "oauth_access_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "oauth_access_token_refresh_id_idx" ON "oauth_access_token" USING btree ("refresh_id");--> statement-breakpoint
CREATE INDEX "oauth_client_user_id_idx" ON "oauth_client" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_client_resource_client_id_idx" ON "oauth_client_resource" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_client_resource_resource_id_idx" ON "oauth_client_resource" USING btree ("resource_id");--> statement-breakpoint
CREATE INDEX "oauth_consent_client_id_idx" ON "oauth_consent" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_consent_user_id_idx" ON "oauth_consent" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_client_id_idx" ON "oauth_refresh_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_session_id_idx" ON "oauth_refresh_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_user_id_idx" ON "oauth_refresh_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_authorization_code_id_idx" ON "oauth_refresh_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "org_membership_org_id_idx" ON "org_membership" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "product_org_id_idx" ON "product" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "product_org_active_idx" ON "product" USING btree ("org_id","active");--> statement-breakpoint
CREATE INDEX "quote_item_quote_id_idx" ON "quote_item" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "quote_org_id_idx" ON "quote" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "quote_org_status_idx" ON "quote" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_org_number_idx" ON "quote" USING btree ("org_id","quote_number");--> statement-breakpoint
CREATE UNIQUE INDEX "user_preferences_user_id_idx" ON "user_preferences" USING btree ("user_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "accountant_package" AS PERMISSIVE FOR ALL TO public USING ("accountant_package"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("accountant_package"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "activities" AS PERMISSIVE FOR ALL TO public USING ("activities"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("activities"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "ai_chat_thread" AS PERMISSIVE FOR ALL TO public USING ("ai_chat_thread"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("ai_chat_thread"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "ai_settings" AS PERMISSIVE FOR ALL TO public USING ("ai_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("ai_settings"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "ai_usage" AS PERMISSIVE FOR ALL TO public USING ("ai_usage"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("ai_usage"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "connector_sync_state" AS PERMISSIVE FOR ALL TO public USING ("connector_sync_state"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("connector_sync_state"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "contact" AS PERMISSIVE FOR ALL TO public USING ("contact"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("contact"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "country_integration_credential" AS PERMISSIVE FOR ALL TO public USING ("country_integration_credential"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("country_integration_credential"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "country_integration_submission" AS PERMISSIVE FOR ALL TO public USING ("country_integration_submission"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("country_integration_submission"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "credit_note" AS PERMISSIVE FOR ALL TO public USING ("credit_note"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("credit_note"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "document_flag" AS PERMISSIVE FOR ALL TO public USING ("document_flag"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("document_flag"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense_category" AS PERMISSIVE FOR ALL TO public USING ("expense_category"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense_category"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "expense" AS PERMISSIVE FOR ALL TO public USING ("expense"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("expense"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "inbound_document" AS PERMISSIVE FOR ALL TO public USING ("inbound_document"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("inbound_document"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "invoice_number_sequence" AS PERMISSIVE FOR ALL TO public USING ("invoice_number_sequence"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("invoice_number_sequence"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "invoice" AS PERMISSIVE FOR ALL TO public USING ("invoice"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("invoice"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "job_outbox" AS PERMISSIVE FOR ALL TO public USING ("job_outbox"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("job_outbox"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "mailbox_account" AS PERMISSIVE FOR ALL TO public USING ("mailbox_account"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("mailbox_account"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "org_membership" AS PERMISSIVE FOR ALL TO public USING ("org_membership"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("org_membership"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "user_lookup" ON "org_membership" AS PERMISSIVE FOR SELECT TO public USING ("org_membership"."user_id" = nullif(current_setting('app.user_id', true), ''));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "organisation" AS PERMISSIVE FOR ALL TO public USING ("organisation"."id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("organisation"."id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "user_lookup" ON "organisation" AS PERMISSIVE FOR SELECT TO public USING ("organisation"."id" in (select "org_id" from "org_membership" where "user_id" = nullif(current_setting('app.user_id', true), '')));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "product" AS PERMISSIVE FOR ALL TO public USING ("product"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("product"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "quote" AS PERMISSIVE FOR ALL TO public USING ("quote"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("quote"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);