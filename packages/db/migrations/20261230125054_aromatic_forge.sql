DROP POLICY "parent_isolation" ON "credit_note_item" CASCADE;--> statement-breakpoint
DROP TABLE "credit_note_item" CASCADE;--> statement-breakpoint
DROP POLICY "org_isolation" ON "credit_note" CASCADE;--> statement-breakpoint
DROP TABLE "credit_note" CASCADE;--> statement-breakpoint
DROP POLICY "parent_isolation" ON "invoice_attachment" CASCADE;--> statement-breakpoint
DROP TABLE "invoice_attachment" CASCADE;--> statement-breakpoint
DROP POLICY "parent_isolation" ON "invoice_item" CASCADE;--> statement-breakpoint
DROP TABLE "invoice_item" CASCADE;--> statement-breakpoint
DROP POLICY "org_isolation" ON "invoice" CASCADE;--> statement-breakpoint
DROP TABLE "invoice" CASCADE;