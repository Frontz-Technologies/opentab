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
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_org_occurred_idx" ON "ai_usage" USING btree ("org_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "ai_usage" AS PERMISSIVE FOR ALL TO public USING ("ai_usage"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("ai_usage"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);