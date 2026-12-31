ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_expense_id_expense_id_fk";
--> statement-breakpoint
ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_related_expense_id_expense_id_fk";
--> statement-breakpoint
ALTER TABLE "inbound_document" DROP CONSTRAINT "inbound_document_matched_expense_id_expense_id_fk";
--> statement-breakpoint
DROP INDEX "inbound_document_matched_expense_idx";--> statement-breakpoint
ALTER TABLE "document_flag" DROP COLUMN "expense_id";--> statement-breakpoint
ALTER TABLE "document_flag" DROP COLUMN "related_expense_id";--> statement-breakpoint
ALTER TABLE "inbound_document" DROP COLUMN "matched_expense_id";