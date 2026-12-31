DROP POLICY "parent_isolation" ON "expense_attachment" CASCADE;--> statement-breakpoint
DROP TABLE "expense_attachment" CASCADE;--> statement-breakpoint
DROP POLICY "parent_isolation" ON "expense_item" CASCADE;--> statement-breakpoint
DROP TABLE "expense_item" CASCADE;--> statement-breakpoint
DROP POLICY "org_isolation" ON "expense" CASCADE;--> statement-breakpoint
DROP TABLE "expense" CASCADE;--> statement-breakpoint
DROP POLICY "org_isolation" ON "invoice_number_sequence" CASCADE;--> statement-breakpoint
DROP TABLE "invoice_number_sequence" CASCADE;