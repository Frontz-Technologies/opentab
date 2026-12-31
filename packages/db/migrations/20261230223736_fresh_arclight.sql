DROP INDEX "document_link_org_idx";--> statement-breakpoint
DROP INDEX "document_link_to_idx";--> statement-breakpoint
CREATE INDEX "document_link_org_to_idx" ON "document_link" USING btree ("org_id","to_document_id");