ALTER TABLE "file" DROP CONSTRAINT "file_ai_confidence_range";--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "stored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "file" ADD COLUMN "last_used_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "extraction_state";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "extracted_data";--> statement-breakpoint
ALTER TABLE "file" DROP COLUMN "ai_confidence";