ALTER TABLE "inbound_document" ADD COLUMN "counterparty_country" char(2);--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "origin" text NOT NULL;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "proof" varchar(200);--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "auto_document_id" uuid;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_auto_document_fk" FOREIGN KEY ("org_id","auto_document_id") REFERENCES "public"."document"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_auto_document_idx" ON "payment" USING btree ("org_id","auto_document_id");--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_origin_valid" CHECK ("payment"."origin" in ('manual','record','file'));--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_auto_document" CHECK (("payment"."origin" = 'manual') = ("payment"."auto_document_id" IS NULL));--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_proof" CHECK (("payment"."origin" = 'file') = ("payment"."proof" IS NOT NULL) AND ("payment"."proof" IS NULL OR btrim("payment"."proof") <> ''));