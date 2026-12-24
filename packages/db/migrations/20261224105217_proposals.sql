CREATE TABLE "proposal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"channel" text NOT NULL,
	"actor_kind" text NOT NULL,
	"thread_id" uuid,
	"mcp_client_id" text,
	"capability" text NOT NULL,
	"record_id" text,
	"input" jsonb NOT NULL,
	"edited_input" jsonb,
	"diff" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"note" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "proposal_channel_check" CHECK ("proposal"."channel" in ('agent', 'mcp')),
	CONSTRAINT "proposal_actor_kind_check" CHECK ("proposal"."actor_kind" in ('agent', 'mcp_client')),
	CONSTRAINT "proposal_status_check" CHECK ("proposal"."status" in ('pending', 'done', 'rejected', 'withdrawn')),
	CONSTRAINT "proposal_decided_by_check" CHECK ("proposal"."decided_by" in ('user', 'auto')),
	CONSTRAINT "proposal_note_length_check" CHECK (char_length("proposal"."note") <= 500),
	CONSTRAINT "proposal_error_length_check" CHECK (char_length("proposal"."error") <= 500),
	CONSTRAINT "proposal_revision_check" CHECK ("proposal"."revision" >= 0),
	CONSTRAINT "proposal_decided_at_check" CHECK (("proposal"."status" = 'pending') = ("proposal"."decided_at" is null)),
	CONSTRAINT "proposal_actor_pair_check" CHECK (("proposal"."channel" = 'agent' and "proposal"."actor_kind" = 'agent' and "proposal"."mcp_client_id" is null) or ("proposal"."channel" = 'mcp' and "proposal"."actor_kind" = 'mcp_client' and "proposal"."mcp_client_id" is not null and "proposal"."thread_id" is null)),
	CONSTRAINT "proposal_size_check" CHECK (greatest(octet_length("proposal"."input"::text), coalesce(octet_length("proposal"."edited_input"::text), 0)) + octet_length("proposal"."diff"::text) <= 32768)
);
--> statement-breakpoint
ALTER TABLE "proposal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "proposal" ADD CONSTRAINT "proposal_org_id_organisation_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposal" ADD CONSTRAINT "proposal_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_chat_thread" ADD CONSTRAINT "ai_chat_thread_org_id_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "proposal" ADD CONSTRAINT "proposal_org_id_thread_id_ai_chat_thread_org_id_id_fk" FOREIGN KEY ("org_id","thread_id") REFERENCES "public"."ai_chat_thread"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "proposal_org_user_created_idx" ON "proposal" USING btree ("org_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "proposal_org_thread_idx" ON "proposal" USING btree ("org_id","thread_id");--> statement-breakpoint
CREATE INDEX "proposal_user_idx" ON "proposal" USING btree ("user_id");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "proposal" AS PERMISSIVE FOR ALL TO public USING ("proposal"."org_id" = current_setting('app.org_id')::uuid) WITH CHECK ("proposal"."org_id" = current_setting('app.org_id')::uuid);