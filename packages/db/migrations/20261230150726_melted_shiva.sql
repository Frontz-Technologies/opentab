DROP POLICY "parent_isolation" ON "quote_item" CASCADE;--> statement-breakpoint
DROP TABLE "quote_item" CASCADE;--> statement-breakpoint
DROP POLICY "org_isolation" ON "quote" CASCADE;--> statement-breakpoint
DROP TABLE "quote" CASCADE;