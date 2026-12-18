-- Every review card stores why it was raised. Open cards raised before that
-- have no reason: those of records nobody linked are deleted, so the repair
-- decides the record again and raises a card that carries it; those of
-- records already linked or ignored (a mismatch raised on a new draft) get
-- the reason they were raised for. Handled cards are left alone.
DELETE FROM "document_flag" f USING "inbound_document" d WHERE f."inbound_document_id" = d."id" AND d."status" = 1 AND f."status" = 'open' AND f."kind" IN ('possible_duplicate', 'amount_mismatch', 'number_conflict') AND f."detail_json" ->> 'reason' IS NULL;--> statement-breakpoint
UPDATE "document_flag" f SET "detail_json" = jsonb_set(COALESCE(f."detail_json", '{}'::jsonb), '{reason}', '"values_differ"') FROM "inbound_document" d WHERE f."inbound_document_id" = d."id" AND d."status" <> 1 AND f."status" = 'open' AND f."kind" IN ('possible_duplicate', 'amount_mismatch', 'number_conflict') AND f."detail_json" ->> 'reason' IS NULL;
