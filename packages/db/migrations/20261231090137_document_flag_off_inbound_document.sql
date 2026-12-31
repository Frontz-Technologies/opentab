ALTER TABLE "document_flag" DROP CONSTRAINT "document_flag_inbound_document_id_inbound_document_id_fk";
--> statement-breakpoint
DROP INDEX "document_flag_open_kind_idx";--> statement-breakpoint
ALTER TABLE "document_flag" DROP COLUMN "inbound_document_id";