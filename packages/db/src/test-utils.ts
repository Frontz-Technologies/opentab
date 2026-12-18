import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./schema/index";

export type TestDatabase = ReturnType<typeof drizzle<typeof schema>>;

export async function createTestDb(): Promise<{
  db: TestDatabase;
  teardown: () => Promise<void>;
}> {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  await pushSchema(pglite);
  return {
    db,
    teardown: async () => {
      await pglite.close();
    },
  };
}

async function pushSchema(pglite: PGlite) {
  const statements = [
    `CREATE TYPE org_role AS ENUM ('owner', 'admin', 'member', 'accountant')`,

    `CREATE TABLE IF NOT EXISTS "user" (
      "id" text PRIMARY KEY,
      "email" varchar(255) NOT NULL UNIQUE,
      "name" varchar(255) NOT NULL,
      "password_hash" text NOT NULL DEFAULT '',
      "email_verified" boolean NOT NULL DEFAULT false,
      "locale" varchar(5) NOT NULL DEFAULT 'en',
      "timezone" varchar(50) NOT NULL DEFAULT 'UTC',
      "image" text,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "organisation" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "name" varchar(255) NOT NULL,
      "slug" varchar(100) NOT NULL UNIQUE,
      "tax_id" varchar(50),
      "tax_authority" varchar(255),
      "country_code" varchar(2),
      "default_currency" varchar(3) NOT NULL DEFAULT 'EUR',
      "fiscal_year_start" integer NOT NULL DEFAULT 1,
      "address_line1" varchar(255),
      "address_line2" varchar(255),
      "city" varchar(100),
      "postal_code" varchar(20),
      "region" varchar(100),
      "phone" varchar(50),
      "email" varchar(255),
      "logo_url" text,
      "tax_settings" jsonb,
      "setup_completed_steps" jsonb NOT NULL DEFAULT '[]',
      "is_demo" boolean NOT NULL DEFAULT false,
      "vat_registered" boolean,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "org_membership" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "role" org_role NOT NULL DEFAULT 'owner',
      "invited_at" timestamp,
      "accepted_at" timestamp,
      CONSTRAINT "org_membership_user_id_unique" UNIQUE ("user_id")
    )`,

    `CREATE TABLE IF NOT EXISTS "session" (
      "id" text PRIMARY KEY,
      "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
      "token" text NOT NULL UNIQUE,
      "expires_at" timestamp NOT NULL,
      "ip_address" text,
      "user_agent" text,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "account" (
      "id" text PRIMARY KEY,
      "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
      "account_id" text NOT NULL,
      "provider_id" text NOT NULL,
      "access_token" text,
      "refresh_token" text,
      "access_token_expires_at" timestamp,
      "refresh_token_expires_at" timestamp,
      "scope" text,
      "id_token" text,
      "password" text,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "verification" (
      "id" text PRIMARY KEY,
      "identifier" text NOT NULL,
      "value" text NOT NULL,
      "expires_at" timestamp NOT NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "jwks" (
      "id" text PRIMARY KEY,
      "public_key" text NOT NULL,
      "private_key" text NOT NULL,
      "created_at" timestamp NOT NULL,
      "expires_at" timestamp,
      "alg" text,
      "crv" text
    )`,

    `CREATE TABLE IF NOT EXISTS "oauth_client" (
      "id" text PRIMARY KEY,
      "client_id" text NOT NULL UNIQUE,
      "client_secret" text,
      "client_discovery_id" text,
      "disabled" boolean DEFAULT false,
      "skip_consent" boolean,
      "enable_end_session" boolean,
      "subject_type" text,
      "scopes" text[],
      "client_credentials_scopes" text[] DEFAULT '{}',
      "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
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
      "metadata" jsonb
    )`,
    `CREATE INDEX IF NOT EXISTS "oauth_client_user_id_idx" ON "oauth_client" ("user_id")`,

    `CREATE TABLE IF NOT EXISTS "oauth_resource" (
      "id" text PRIMARY KEY,
      "identifier" text NOT NULL UNIQUE,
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
      "metadata" jsonb
    )`,

    `CREATE TABLE IF NOT EXISTS "oauth_client_resource" (
      "id" text PRIMARY KEY,
      "client_id" text NOT NULL REFERENCES "oauth_client"("client_id") ON DELETE CASCADE,
      "resource_id" text NOT NULL REFERENCES "oauth_resource"("identifier") ON DELETE CASCADE,
      "metadata" jsonb,
      "created_at" timestamp
    )`,
    `CREATE INDEX IF NOT EXISTS "oauth_client_resource_client_id_idx" ON "oauth_client_resource" ("client_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_client_resource_resource_id_idx" ON "oauth_client_resource" ("resource_id")`,

    `CREATE TABLE IF NOT EXISTS "oauth_refresh_token" (
      "id" text PRIMARY KEY,
      "token" text NOT NULL UNIQUE,
      "client_id" text NOT NULL REFERENCES "oauth_client"("client_id") ON DELETE CASCADE,
      "session_id" text REFERENCES "session"("id") ON DELETE SET NULL,
      "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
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
      "scopes" text[] NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_client_id_idx" ON "oauth_refresh_token" ("client_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_session_id_idx" ON "oauth_refresh_token" ("session_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_user_id_idx" ON "oauth_refresh_token" ("user_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_authorization_code_id_idx" ON "oauth_refresh_token" ("authorization_code_id")`,

    `CREATE TABLE IF NOT EXISTS "oauth_access_token" (
      "id" text PRIMARY KEY,
      "token" text NOT NULL UNIQUE,
      "client_id" text NOT NULL REFERENCES "oauth_client"("client_id") ON DELETE CASCADE,
      "session_id" text REFERENCES "session"("id") ON DELETE SET NULL,
      "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
      "reference_id" text,
      "authorization_code_id" text,
      "resources" text[],
      "requested_user_info_claims" text[],
      "refresh_id" text REFERENCES "oauth_refresh_token"("id") ON DELETE CASCADE,
      "expires_at" timestamp NOT NULL,
      "created_at" timestamp NOT NULL,
      "revoked" timestamp,
      "confirmation" jsonb,
      "scopes" text[] NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "oauth_access_token_client_id_idx" ON "oauth_access_token" ("client_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_access_token_session_id_idx" ON "oauth_access_token" ("session_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_access_token_user_id_idx" ON "oauth_access_token" ("user_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_access_token_authorization_code_id_idx" ON "oauth_access_token" ("authorization_code_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_access_token_refresh_id_idx" ON "oauth_access_token" ("refresh_id")`,

    `CREATE TABLE IF NOT EXISTS "oauth_consent" (
      "id" text PRIMARY KEY,
      "client_id" text NOT NULL REFERENCES "oauth_client"("client_id") ON DELETE CASCADE,
      "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
      "reference_id" text,
      "resources" text[],
      "requested_user_info_claims" text[],
      "scopes" text[] NOT NULL,
      "created_at" timestamp NOT NULL,
      "updated_at" timestamp NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "oauth_consent_client_id_idx" ON "oauth_consent" ("client_id")`,
    `CREATE INDEX IF NOT EXISTS "oauth_consent_user_id_idx" ON "oauth_consent" ("user_id")`,

    `CREATE TABLE IF NOT EXISTS "oauth_client_assertion" (
      "id" text PRIMARY KEY,
      "expires_at" timestamp NOT NULL
    )`,

    `CREATE TYPE contact_type AS ENUM ('client', 'supplier', 'both')`,

    `CREATE TYPE contact_classification AS ENUM ('individual', 'business', 'government')`,

    `CREATE TABLE IF NOT EXISTS "contact" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "type" contact_type NOT NULL DEFAULT 'client',
      "classification" contact_classification NOT NULL DEFAULT 'business',
      "company" varchar(255),
      "first_name" varchar(255),
      "last_name" varchar(255),
      "display_name" varchar(255) NOT NULL,
      "email" varchar(255),
      "phone" varchar(50),
      "vat_number" varchar(50),
      "vat_validated" boolean NOT NULL DEFAULT false,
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
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX "contact_import_idempotency_idx" ON "contact" ("org_id", "import_idempotency_key") WHERE "import_idempotency_key" IS NOT NULL`,

    `CREATE TYPE tax_category AS ENUM ('standard', 'reduced', 'super_reduced', 'zero_rated', 'exempt', 'reverse_charge')`,

    `CREATE TABLE IF NOT EXISTS "product" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "name" varchar(255) NOT NULL,
      "description" text,
      "unit_price" numeric(12,2) NOT NULL DEFAULT '0.00',
      "unit" varchar(50) NOT NULL DEFAULT 'item',
      "tax_category" tax_category NOT NULL DEFAULT 'standard',
      "vat_rate" numeric(5,2),
      "active" boolean NOT NULL DEFAULT true,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "invoice" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "contact_id" uuid NOT NULL REFERENCES "contact"("id"),
      "status" integer NOT NULL DEFAULT 1,
      "invoice_number" varchar(50),
      "issue_date" date NOT NULL,
      "due_date" date,
      "currency_code" varchar(3) NOT NULL DEFAULT 'EUR',
      "exchange_rate" numeric(12,6) NOT NULL DEFAULT '1.000000',
      "subtotal" numeric(12,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "amount_paid" numeric(12,2) NOT NULL DEFAULT '0.00',
      "balance" numeric(12,2) NOT NULL DEFAULT '0.00',
      "uses_inclusive_tax" boolean NOT NULL DEFAULT false,
      "contact_name" varchar(255) NOT NULL,
      "contact_email" varchar(255),
      "contact_vat_number" varchar(50),
      "contact_address" text,
      "notes" text,
      "terms" text,
      "internal_notes" text,
      "sent_at" timestamp,
      "paid_at" timestamp,
      "recurring_invoice_id" uuid,
      "quote_id" uuid,
      "import_idempotency_key" varchar(64),
      "origin" varchar(20) NOT NULL DEFAULT 'opentab',
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX "invoice_org_number_idx" ON "invoice" ("org_id", "invoice_number")`,
    `CREATE UNIQUE INDEX "invoice_import_idempotency_idx" ON "invoice" ("org_id", "import_idempotency_key") WHERE "import_idempotency_key" IS NOT NULL`,

    `CREATE TABLE IF NOT EXISTS "invoice_item" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "invoice_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE CASCADE,
      "product_id" uuid,
      "sort_order" integer NOT NULL DEFAULT 0,
      "name" varchar(255) NOT NULL,
      "description" text,
      "quantity" numeric(12,4) NOT NULL DEFAULT '1',
      "unit_price" numeric(12,2) NOT NULL DEFAULT '0.00',
      "unit" varchar(50),
      "tax_category" varchar(50) NOT NULL DEFAULT 'standard',
      "tax_rate" numeric(5,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "line_total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "invoice_number_sequence" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "type" varchar(20) NOT NULL,
      "prefix" varchar(20) NOT NULL DEFAULT 'INV-',
      "next_number" integer NOT NULL DEFAULT 1,
      "digit_count" integer NOT NULL DEFAULT 4,
      "include_year" boolean NOT NULL DEFAULT false,
      "pattern" text,
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX "invoice_seq_org_type_idx" ON "invoice_number_sequence" ("org_id", "type")`,

    `CREATE TABLE IF NOT EXISTS "credit_note" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "contact_id" uuid NOT NULL REFERENCES "contact"("id"),
      "credit_note_number" varchar(50),
      "invoice_id" uuid REFERENCES "invoice"("id") ON DELETE SET NULL,
      "status" integer NOT NULL DEFAULT 1,
      "issue_date" date NOT NULL,
      "currency_code" varchar(3) NOT NULL DEFAULT 'EUR',
      "exchange_rate" numeric(12,6) NOT NULL DEFAULT '1.000000',
      "subtotal" numeric(12,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "uses_inclusive_tax" boolean NOT NULL DEFAULT false,
      "contact_name" varchar(255) NOT NULL,
      "contact_email" varchar(255),
      "contact_vat_number" varchar(50),
      "contact_address" text,
      "reason" text NOT NULL,
      "reason_note" text,
      "notes" text,
      "terms" text,
      "sent_at" timestamp,
      "origin" varchar(20) NOT NULL DEFAULT 'opentab',
      "import_idempotency_key" varchar(64),
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX "credit_note_org_id_idx" ON "credit_note" ("org_id")`,
    `CREATE INDEX "credit_note_org_status_idx" ON "credit_note" ("org_id", "status")`,
    `CREATE INDEX "credit_note_invoice_id_idx" ON "credit_note" ("invoice_id")`,
    `CREATE UNIQUE INDEX "credit_note_org_number_idx" ON "credit_note" ("org_id", "credit_note_number") WHERE NOT ("origin" = 'external' AND "status" = 4)`,
    `CREATE UNIQUE INDEX "credit_note_import_idempotency_idx" ON "credit_note" ("org_id", "import_idempotency_key") WHERE "import_idempotency_key" IS NOT NULL`,

    `CREATE TABLE IF NOT EXISTS "credit_note_item" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "credit_note_id" uuid NOT NULL REFERENCES "credit_note"("id") ON DELETE CASCADE,
      "product_id" uuid,
      "sort_order" integer NOT NULL DEFAULT 0,
      "name" varchar(255) NOT NULL,
      "description" text,
      "quantity" numeric(12,4) NOT NULL DEFAULT '1',
      "unit_price" numeric(12,2) NOT NULL DEFAULT '0.00',
      "unit" varchar(50),
      "tax_category" varchar(50) NOT NULL DEFAULT 'standard',
      "tax_rate" numeric(5,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "line_total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX "credit_note_item_cn_id_idx" ON "credit_note_item" ("credit_note_id")`,

    `CREATE TABLE IF NOT EXISTS "quote" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "contact_id" uuid NOT NULL REFERENCES "contact"("id"),
      "status" integer NOT NULL DEFAULT 1,
      "quote_number" varchar(50) NOT NULL,
      "issue_date" date NOT NULL,
      "valid_until" date,
      "invoice_id" uuid,
      "currency_code" varchar(3) NOT NULL DEFAULT 'EUR',
      "exchange_rate" numeric(12,6) NOT NULL DEFAULT '1.000000',
      "subtotal" numeric(12,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "uses_inclusive_tax" boolean NOT NULL DEFAULT false,
      "contact_name" varchar(255) NOT NULL,
      "contact_email" varchar(255),
      "contact_vat_number" varchar(50),
      "contact_address" text,
      "notes" text,
      "terms" text,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX "quote_org_number_idx" ON "quote" ("org_id", "quote_number")`,

    `CREATE TABLE IF NOT EXISTS "quote_item" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "quote_id" uuid NOT NULL REFERENCES "quote"("id") ON DELETE CASCADE,
      "product_id" uuid,
      "sort_order" integer NOT NULL DEFAULT 0,
      "name" varchar(255) NOT NULL,
      "description" text,
      "quantity" numeric(12,4) NOT NULL DEFAULT '1',
      "unit_price" numeric(12,2) NOT NULL DEFAULT '0.00',
      "unit" varchar(50),
      "tax_category" varchar(50) NOT NULL DEFAULT 'standard',
      "tax_rate" numeric(5,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "line_total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "recurring_invoice" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "contact_id" uuid NOT NULL REFERENCES "contact"("id"),
      "status" integer NOT NULL DEFAULT 1,
      "frequency" integer NOT NULL DEFAULT 5,
      "start_date" date NOT NULL,
      "end_date" date,
      "next_send_date" date NOT NULL,
      "remaining_cycles" integer,
      "auto_send" boolean NOT NULL DEFAULT false,
      "uses_inclusive_tax" boolean NOT NULL DEFAULT false,
      "currency_code" varchar(3) NOT NULL DEFAULT 'EUR',
      "notes" text,
      "terms" text,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "recurring_invoice_item" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "recurring_invoice_id" uuid NOT NULL REFERENCES "recurring_invoice"("id") ON DELETE CASCADE,
      "product_id" uuid,
      "sort_order" integer NOT NULL DEFAULT 0,
      "name" varchar(255) NOT NULL,
      "description" text,
      "quantity" numeric(12,4) NOT NULL DEFAULT '1',
      "unit_price" numeric(12,2) NOT NULL DEFAULT '0.00',
      "unit" varchar(50),
      "tax_category" varchar(50) NOT NULL DEFAULT 'standard',
      "tax_rate" numeric(5,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "line_total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TYPE expense_group_type AS ENUM ('operating_expense', 'purchase', 'asset', 'other')`,

    `CREATE TABLE IF NOT EXISTS "expense_group" (
      "code" varchar(30) PRIMARY KEY,
      "name_en" varchar(100) NOT NULL,
      "name_es" varchar(100),
      "name_el" varchar(100),
      "name_de" varchar(100),
      "description_en" text,
      "icon" varchar(50),
      "sort_order" integer NOT NULL DEFAULT 0,
      "active" boolean NOT NULL DEFAULT true,
      "type" expense_group_type NOT NULL DEFAULT 'operating_expense',
      "type_color" varchar(7),
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,

    `INSERT INTO "expense_group" ("code", "name_en", "sort_order", "type") VALUES
      ('rent', 'Rent & Leasing', 1, 'operating_expense'),
      ('utilities', 'Utilities', 2, 'operating_expense'),
      ('telecom', 'Telecommunications', 3, 'operating_expense'),
      ('office_supplies', 'Office Supplies & Materials', 4, 'operating_expense'),
      ('software', 'Software & Subscriptions', 5, 'operating_expense'),
      ('hardware', 'Hardware & Equipment', 6, 'operating_expense'),
      ('professional_services', 'Professional Services', 7, 'operating_expense'),
      ('marketing', 'Marketing & Advertising', 8, 'operating_expense'),
      ('travel', 'Travel', 9, 'operating_expense'),
      ('transport', 'Local Transport', 10, 'operating_expense'),
      ('insurance', 'Insurance', 11, 'operating_expense'),
      ('meals_entertainment', 'Meals & Entertainment', 12, 'operating_expense'),
      ('bank_fees', 'Bank & Financial Fees', 13, 'operating_expense'),
      ('training', 'Training & Education', 14, 'operating_expense'),
      ('taxes_contributions', 'Taxes & Social Contributions', 15, 'other'),
      ('other', 'Other Expenses', 16, 'other'),
      ('salaries', 'Salaries', 17, 'operating_expense'),
      ('employee_benefits', 'Employee Benefits', 18, 'operating_expense'),
      ('repairs_maintenance', 'Repairs & Maintenance', 19, 'operating_expense'),
      ('purchases', 'Purchases & Inventory', 20, 'purchase')
    ON CONFLICT DO NOTHING`,

    `CREATE TABLE IF NOT EXISTS "expense_category" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "group_code" varchar(30) NOT NULL REFERENCES "expense_group"("code"),
      "code" varchar(50) NOT NULL,
      "name" varchar(255) NOT NULL,
      "color" varchar(7),
      "icon" varchar(50),
      "sort_order" integer NOT NULL DEFAULT 0,
      "active" boolean NOT NULL DEFAULT true,
      "is_default" boolean NOT NULL DEFAULT false,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now(),
      UNIQUE("org_id", "code")
    )`,

    `CREATE TABLE IF NOT EXISTS "expense" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "contact_id" uuid REFERENCES "contact"("id"),
      "category_id" uuid REFERENCES "expense_category"("id"),
      "expense_number" varchar(50) NOT NULL,
      "supplier_invoice_number" varchar(100),
      "expense_date" date NOT NULL,
      "payment_date" date,
      "currency_code" varchar(3) NOT NULL DEFAULT 'EUR',
      "exchange_rate" numeric(12,6) NOT NULL DEFAULT '1.000000',
      "subtotal" numeric(12,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "uses_inclusive_tax" boolean NOT NULL DEFAULT false,
      "contact_name" varchar(255),
      "contact_vat_number" varchar(50),
      "description" text,
      "notes" text,
      "recurring_expense_id" uuid,
      "source" varchar(20) NOT NULL DEFAULT 'manual',
      "file_hash" varchar(64),
      "import_idempotency_key" varchar(64),
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now(),
      UNIQUE("org_id", "expense_number")
    )`,

    `CREATE UNIQUE INDEX "expense_import_idempotency_idx" ON "expense" ("org_id", "import_idempotency_key") WHERE "import_idempotency_key" IS NOT NULL`,

    `CREATE TABLE IF NOT EXISTS "expense_item" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "expense_id" uuid NOT NULL REFERENCES "expense"("id") ON DELETE CASCADE,
      "sort_order" integer NOT NULL DEFAULT 0,
      "name" varchar(255) NOT NULL,
      "description" text,
      "quantity" numeric(12,4) NOT NULL DEFAULT '1',
      "unit_price" numeric(12,2) NOT NULL DEFAULT '0.00',
      "tax_rate" numeric(5,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "line_total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "expense_attachment" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "expense_id" uuid NOT NULL REFERENCES "expense"("id") ON DELETE CASCADE,
      "file_path" text NOT NULL,
      "file_name" varchar(255) NOT NULL,
      "mime_type" varchar(100) NOT NULL,
      "file_size" integer NOT NULL,
      "file_hash" varchar(64) NOT NULL,
      "ai_status" varchar(20) NOT NULL DEFAULT 'pending',
      "extracted_data" jsonb,
      "ai_confidence" numeric(3,2),
      "uploaded_at" timestamp NOT NULL DEFAULT now(),
      "ai_processed_at" timestamp
    )`,

    `CREATE TABLE IF NOT EXISTS "recurring_expense" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "contact_id" uuid REFERENCES "contact"("id"),
      "category_id" uuid REFERENCES "expense_category"("id"),
      "status" integer NOT NULL DEFAULT 1,
      "frequency" integer NOT NULL DEFAULT 4,
      "start_date" date NOT NULL,
      "end_date" date,
      "next_run_date" date NOT NULL,
      "remaining_cycles" integer,
      "auto_confirm" boolean NOT NULL DEFAULT false,
      "currency_code" varchar(3) NOT NULL DEFAULT 'EUR',
      "uses_inclusive_tax" boolean NOT NULL DEFAULT false,
      "description" text,
      "notes" text,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "recurring_expense_item" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "recurring_expense_id" uuid NOT NULL REFERENCES "recurring_expense"("id") ON DELETE CASCADE,
      "sort_order" integer NOT NULL DEFAULT 0,
      "name" varchar(255) NOT NULL,
      "description" text,
      "quantity" numeric(12,4) NOT NULL DEFAULT '1',
      "unit_price" numeric(12,2) NOT NULL DEFAULT '0.00',
      "tax_rate" numeric(5,2) NOT NULL DEFAULT '0.00',
      "tax_amount" numeric(12,2) NOT NULL DEFAULT '0.00',
      "line_total" numeric(12,2) NOT NULL DEFAULT '0.00',
      "created_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "country_integration_credential" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "country_code" varchar(2) NOT NULL,
      "kind" varchar(50) NOT NULL,
      "config_json" jsonb NOT NULL,
      "is_active" boolean NOT NULL DEFAULT true,
      "last_validated_at" timestamp,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX "country_integration_credential_org_kind_idx" ON "country_integration_credential" ("org_id", "country_code", "kind")`,

    `CREATE TABLE IF NOT EXISTS "country_integration_submission" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "country_code" varchar(2) NOT NULL,
      "kind" varchar(50) NOT NULL,
      "invoice_id" uuid REFERENCES "invoice"("id") ON DELETE CASCADE,
      "expense_id" uuid REFERENCES "expense"("id") ON DELETE CASCADE,
      "credit_note_id" uuid REFERENCES "credit_note"("id") ON DELETE CASCADE,
      "status" integer NOT NULL DEFAULT 1,
      "external_id" varchar(100),
      "qr_url" text,
      "request_json" jsonb,
      "response_json" jsonb,
      "error_code" varchar(50),
      "error_message" text,
      "attempt_count" integer NOT NULL DEFAULT 0,
      "next_retry_at" timestamp,
      "submitted_at" timestamp,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "inbound_document" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "country_code" varchar(2) NOT NULL,
      "kind" varchar(50) NOT NULL,
      "counterparty_tax_id" varchar(50),
      "counterparty_name" varchar(255),
      "amount" numeric(12,2),
      "source_gross_amount" numeric(12,2),
      "self_assessed_vat" numeric(12,2),
      "booked_vat" numeric(12,2),
      "review_reason" varchar(40),
      "currency" varchar(3),
      "issue_date" date,
      "external_ref" varchar(255),
      "source_uid" varchar(100),
      "withheld_amount" numeric(12,2),
      "bare_number" varchar(100),
      "direction" varchar(10) NOT NULL CONSTRAINT "inbound_document_direction_check" CHECK ("direction" IN ('purchase', 'sale')),
      "document_number" varchar(100),
      "document_number_normalized" varchar(100),
      "raw_payload_json" jsonb,
      "source" varchar(30) NOT NULL DEFAULT 'mydata_received',
      "content_sha256" varchar(64),
      "file_path" text,
      "file_name" varchar(255),
      "mime_type" varchar(100),
      "file_size" integer,
      "fetched_at" timestamp,
      "pdf_state" varchar(20),
      "pdf_reason" varchar(40),
      "pdf_attempts" integer NOT NULL DEFAULT 0,
      "pdf_next_attempt_at" timestamp,
      "pdf_url_hash" varchar(64),
      "pdf_host" varchar(255),
      "link_method" varchar(30),
      "ignore_reason" text,
      "status" integer NOT NULL DEFAULT 1,
      "matched_expense_id" uuid REFERENCES "expense"("id") ON DELETE SET NULL,
      "matched_invoice_id" uuid REFERENCES "invoice"("id") ON DELETE SET NULL,
      "matched_credit_note_id" uuid REFERENCES "credit_note"("id") ON DELETE SET NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX IF NOT EXISTS "inbound_document_org_source_ref_idx" ON "inbound_document" ("org_id", "source", "external_ref")`,
    `CREATE INDEX IF NOT EXISTS "inbound_document_pdf_state_idx" ON "inbound_document" ("pdf_state", "pdf_next_attempt_at")`,
    `CREATE INDEX IF NOT EXISTS "inbound_document_org_sha256_idx" ON "inbound_document" ("org_id", "content_sha256")`,

    // expense_attachment is created before inbound_document, so its
    // inbound_document link is added here.
    `ALTER TABLE "expense_attachment" ADD COLUMN IF NOT EXISTS "inbound_document_id" uuid REFERENCES "inbound_document"("id") ON DELETE SET NULL`,
    `ALTER TABLE "expense_attachment" ADD COLUMN IF NOT EXISTS "provenance" varchar(20) NOT NULL DEFAULT 'manual'`,

    `CREATE TABLE IF NOT EXISTS "invoice_attachment" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "invoice_id" uuid NOT NULL REFERENCES "invoice"("id") ON DELETE CASCADE,
      "inbound_document_id" uuid REFERENCES "inbound_document"("id") ON DELETE SET NULL,
      "file_path" text NOT NULL,
      "file_name" varchar(255) NOT NULL,
      "mime_type" varchar(100) NOT NULL,
      "file_size" integer NOT NULL,
      "file_hash" varchar(64) NOT NULL,
      "provenance" varchar(20) NOT NULL DEFAULT 'manual',
      "uploaded_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE TABLE IF NOT EXISTS "document_flag" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "kind" varchar(50) NOT NULL,
      "invoice_id" uuid REFERENCES "invoice"("id") ON DELETE CASCADE,
      "expense_id" uuid REFERENCES "expense"("id") ON DELETE CASCADE,
      "related_expense_id" uuid REFERENCES "expense"("id") ON DELETE CASCADE,
      "credit_note_id" uuid REFERENCES "credit_note"("id") ON DELETE CASCADE,
      "inbound_document_id" uuid REFERENCES "inbound_document"("id") ON DELETE CASCADE,
      "detail_json" jsonb,
      "status" varchar(20) NOT NULL DEFAULT 'open',
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE INDEX IF NOT EXISTS "document_flag_org_status_idx" ON "document_flag" ("org_id", "status")`,

    `CREATE UNIQUE INDEX IF NOT EXISTS "document_flag_open_kind_idx" ON "document_flag" ("org_id", "inbound_document_id", "kind") WHERE "status" = 'open'`,

    `CREATE TABLE IF NOT EXISTS "connector_sync_state" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "connector" varchar(100) NOT NULL,
      "cursor_json" jsonb,
      "last_started_at" timestamp,
      "last_success_at" timestamp,
      "last_error" text,
      "last_counts_json" jsonb,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX IF NOT EXISTS "connector_sync_state_org_connector_idx" ON "connector_sync_state" ("org_id", "connector")`,

    `CREATE TABLE IF NOT EXISTS "ai_settings" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "enabled" boolean NOT NULL DEFAULT false,
      "api_key_encrypted" text,
      "api_key_iv" varchar(32),
      "api_key_last4" varchar(4),
      "base_url" text,
      "chat_model" text,
      "extraction_model" text,
      "receipt_extraction_enabled" boolean NOT NULL DEFAULT true,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX "ai_settings_org_id_idx" ON "ai_settings" ("org_id")`,

    `CREATE TABLE IF NOT EXISTS "mailbox_account" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "preset" varchar(30) NOT NULL,
      "host" varchar(255) NOT NULL,
      "port" integer NOT NULL,
      "security" varchar(10) NOT NULL DEFAULT 'tls',
      "username" varchar(255) NOT NULL,
      "password_encrypted" text NOT NULL,
      "folder" varchar(255) NOT NULL DEFAULT 'INBOX',
      "enabled" boolean NOT NULL DEFAULT true,
      "max_age_days" integer NOT NULL DEFAULT 60,
      "last_tested_at" timestamp,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX IF NOT EXISTS "mailbox_account_org_idx" ON "mailbox_account" ("org_id")`,

    `CREATE TABLE IF NOT EXISTS "ai_chat_thread" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
      "title" text NOT NULL,
      "messages_json" text NOT NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE INDEX IF NOT EXISTS "ai_chat_thread_org_user_updated_idx" ON "ai_chat_thread" ("org_id", "user_id", "updated_at")`,

    `CREATE TABLE IF NOT EXISTS "user_preferences" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
      "locale" varchar(5) NOT NULL DEFAULT 'en',
      "date_format" varchar(20) NOT NULL DEFAULT 'DD/MM/YYYY',
      "number_format" varchar(10) NOT NULL DEFAULT 'eu',
      "notify_invoice_paid" boolean NOT NULL DEFAULT true,
      "notify_expense_approved" boolean NOT NULL DEFAULT true,
      "theme" varchar(20) NOT NULL DEFAULT 'dark',
      "density" varchar(20) NOT NULL DEFAULT 'comfortable',
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )`,

    `CREATE UNIQUE INDEX "user_preferences_user_id_idx" ON "user_preferences" ("user_id")`,

    `CREATE TABLE IF NOT EXISTS "activities" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "entity_type" text NOT NULL,
      "entity_id" uuid NOT NULL,
      "user_id" text REFERENCES "user"("id") ON DELETE SET NULL,
      "type" text NOT NULL,
      "payload" jsonb,
      "is_system" boolean NOT NULL DEFAULT false,
      "created_at" timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE INDEX "activities_entity_idx" ON "activities" ("entity_type", "entity_id", "created_at")`,
    `CREATE INDEX "activities_org_idx" ON "activities" ("org_id", "created_at")`,

    `CREATE TABLE IF NOT EXISTS "accountant_package" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "period" varchar(7) NOT NULL,
      "status" varchar(20) NOT NULL DEFAULT 'building',
      "file_path" text,
      "file_size" bigint,
      "entry_count" integer,
      "missing_count" integer,
      "share_token_hash" varchar(64),
      "share_password_hash" text,
      "share_max_downloads" integer,
      "share_expires_at" timestamp,
      "share_revoked_at" timestamp,
      "share_access_count" integer NOT NULL DEFAULT 0,
      "share_failed_attempts" integer NOT NULL DEFAULT 0,
      "share_locked_until" timestamp,
      "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "expires_at" timestamp,
      CONSTRAINT "accountant_package_share_secrets_check" CHECK (("share_token_hash" IS NULL) = ("share_password_hash" IS NULL))
    )`,

    `CREATE INDEX "accountant_package_org_period_idx" ON "accountant_package" ("org_id", "period")`,
    `CREATE UNIQUE INDEX "accountant_package_share_token_hash_idx" ON "accountant_package" ("share_token_hash") WHERE "share_token_hash" IS NOT NULL`,
    `CREATE UNIQUE INDEX "accountant_package_building_idx" ON "accountant_package" ("org_id", "period") WHERE "status" = 'building'`,

    `CREATE TABLE IF NOT EXISTS "job_outbox" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "org_id" uuid NOT NULL REFERENCES "organisation"("id") ON DELETE CASCADE,
      "queue" text NOT NULL,
      "payload" jsonb NOT NULL,
      "attempts" integer NOT NULL DEFAULT 0,
      "next_attempt_at" timestamptz NOT NULL DEFAULT now(),
      "last_error" text,
      "failed_at" timestamptz,
      "created_at" timestamptz NOT NULL DEFAULT now()
    )`,

    `CREATE INDEX "job_outbox_due_idx" ON "job_outbox" ("next_attempt_at") WHERE "failed_at" IS NULL`,
    `CREATE INDEX "job_outbox_org_idx" ON "job_outbox" ("org_id")`,

    `CREATE TABLE IF NOT EXISTS "fx_rate_cache" (
      "date" date NOT NULL,
      "from_currency" varchar(3) NOT NULL,
      "to_currency" varchar(3) NOT NULL,
      "rate" numeric(18,9) NOT NULL,
      "source" varchar(64) NOT NULL,
      "fetched_at" timestamp with time zone NOT NULL DEFAULT now(),
      PRIMARY KEY ("date", "from_currency", "to_currency")
    )`,
  ];

  for (const sql of statements) {
    await pglite.query(sql);
  }
}
