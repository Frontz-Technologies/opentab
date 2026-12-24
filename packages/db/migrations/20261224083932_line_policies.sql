SET LOCAL lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "credit_note_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expense_attachment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expense_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invoice_attachment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invoice_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "quote_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "parent_isolation" ON "credit_note_item" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from "credit_note" where "credit_note"."id" = "credit_note_item"."credit_note_id")) WITH CHECK (exists (select 1 from "credit_note" where "credit_note"."id" = "credit_note_item"."credit_note_id"));--> statement-breakpoint
CREATE POLICY "parent_isolation" ON "expense_attachment" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from "expense" where "expense"."id" = "expense_attachment"."expense_id")) WITH CHECK (exists (select 1 from "expense" where "expense"."id" = "expense_attachment"."expense_id"));--> statement-breakpoint
CREATE POLICY "parent_isolation" ON "expense_item" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from "expense" where "expense"."id" = "expense_item"."expense_id")) WITH CHECK (exists (select 1 from "expense" where "expense"."id" = "expense_item"."expense_id"));--> statement-breakpoint
CREATE POLICY "parent_isolation" ON "invoice_attachment" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from "invoice" where "invoice"."id" = "invoice_attachment"."invoice_id")) WITH CHECK (exists (select 1 from "invoice" where "invoice"."id" = "invoice_attachment"."invoice_id"));--> statement-breakpoint
CREATE POLICY "parent_isolation" ON "invoice_item" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from "invoice" where "invoice"."id" = "invoice_item"."invoice_id")) WITH CHECK (exists (select 1 from "invoice" where "invoice"."id" = "invoice_item"."invoice_id"));--> statement-breakpoint
CREATE POLICY "parent_isolation" ON "quote_item" AS PERMISSIVE FOR ALL TO public USING (exists (select 1 from "quote" where "quote"."id" = "quote_item"."quote_id")) WITH CHECK (exists (select 1 from "quote" where "quote"."id" = "quote_item"."quote_id"));--> statement-breakpoint
-- The limit is per lock, not per migration: each statement may wait up to 30 s.
-- It is given back here so migrations after this one in the same run wait as before.
SET LOCAL lock_timeout = 0;