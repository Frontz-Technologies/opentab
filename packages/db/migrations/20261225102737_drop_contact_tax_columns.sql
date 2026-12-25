DROP INDEX "contact_org_vat_idx";--> statement-breakpoint
ALTER TABLE "contact" DROP COLUMN "vat_number";--> statement-breakpoint
ALTER TABLE "contact" DROP COLUMN "tax_office";--> statement-breakpoint
ALTER TABLE "contact" DROP COLUMN "ar_gemi";