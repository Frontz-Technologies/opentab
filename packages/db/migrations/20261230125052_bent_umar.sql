ALTER TABLE "country_integration_submission" DROP CONSTRAINT "country_integration_submission_invoice_id_invoice_id_fk";
--> statement-breakpoint
ALTER TABLE "country_integration_submission" DROP CONSTRAINT "country_integration_submission_credit_note_id_credit_note_id_fk";
--> statement-breakpoint
ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_invoice_id_invoice_id_fk";
--> statement-breakpoint
ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_credit_note_id_credit_note_id_fk";
--> statement-breakpoint
ALTER TABLE "inbound_document" DROP CONSTRAINT "inbound_document_matched_invoice_id_invoice_id_fk";
--> statement-breakpoint
ALTER TABLE "inbound_document" DROP CONSTRAINT "inbound_document_matched_credit_note_id_credit_note_id_fk";
--> statement-breakpoint
DROP INDEX "country_integration_submission_invoice_idx";--> statement-breakpoint
DROP INDEX "country_integration_submission_credit_note_idx";--> statement-breakpoint
ALTER TABLE "country_integration_submission" DROP COLUMN "invoice_id";--> statement-breakpoint
ALTER TABLE "country_integration_submission" DROP COLUMN "credit_note_id";--> statement-breakpoint
ALTER TABLE "document_flag" DROP COLUMN "invoice_id";--> statement-breakpoint
ALTER TABLE "document_flag" DROP COLUMN "credit_note_id";--> statement-breakpoint
ALTER TABLE "inbound_document" DROP COLUMN "matched_invoice_id";--> statement-breakpoint
ALTER TABLE "inbound_document" DROP COLUMN "matched_credit_note_id";