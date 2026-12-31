ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_expense_id_expense_id_fk";--> statement-breakpoint
ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_related_expense_id_expense_id_fk";--> statement-breakpoint
ALTER TABLE "inbound_document" DROP CONSTRAINT "inbound_document_matched_expense_id_expense_id_fk";--> statement-breakpoint
ALTER TABLE "expense_attachment" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expense_item" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expense" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invoice_number_sequence" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP POLICY "parent_isolation" ON "expense_attachment" CASCADE;--> statement-breakpoint
DROP TABLE "expense_attachment" CASCADE;--> statement-breakpoint
DROP POLICY "parent_isolation" ON "expense_item" CASCADE;--> statement-breakpoint
DROP TABLE "expense_item" CASCADE;--> statement-breakpoint
DROP POLICY "org_isolation" ON "expense" CASCADE;--> statement-breakpoint
DROP TABLE "expense" CASCADE;--> statement-breakpoint
DROP POLICY "org_isolation" ON "invoice_number_sequence" CASCADE;--> statement-breakpoint
DROP TABLE "invoice_number_sequence" CASCADE;--> statement-breakpoint
DROP INDEX "inbound_document_matched_expense_idx";--> statement-breakpoint
ALTER TABLE "document_flag" DROP COLUMN "expense_id";--> statement-breakpoint
ALTER TABLE "document_flag" DROP COLUMN "related_expense_id";--> statement-breakpoint
ALTER TABLE "inbound_document" DROP COLUMN "matched_expense_id";