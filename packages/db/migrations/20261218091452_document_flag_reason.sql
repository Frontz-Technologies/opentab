-- Every review card stores why it was raised. Open cards raised before that
-- have no reason. Those of records nobody linked are deleted so the repair
-- decides the record again and raises a card that carries it (a mail file is
-- marked as not settled, so the sweep takes it up again). Those of records
-- already linked (a draft booked from lines that add up to another total)
-- get the reason they were raised for. Handled cards are left alone.
UPDATE "inbound_document" d SET "raw_payload_json" = jsonb_set(jsonb_set(d."raw_payload_json", '{read,settled}', 'false'::jsonb), '{read,tries}', '0'::jsonb) WHERE d."source" = 'mailbox' AND d."status" = 1 AND d."raw_payload_json" #> '{read}' IS NOT NULL AND EXISTS (SELECT 1 FROM "document_flag" f WHERE f."inbound_document_id" = d."id" AND f."status" = 'open' AND f."kind" IN ('possible_duplicate', 'amount_mismatch', 'number_conflict') AND f."detail_json" ->> 'reason' IS NULL);--> statement-breakpoint
DELETE FROM "document_flag" f USING "inbound_document" d WHERE f."inbound_document_id" = d."id" AND d."status" = 1 AND f."status" = 'open' AND f."kind" IN ('possible_duplicate', 'amount_mismatch', 'number_conflict') AND f."detail_json" ->> 'reason' IS NULL;--> statement-breakpoint
UPDATE "document_flag" f SET "detail_json" = jsonb_set(COALESCE(f."detail_json", '{}'::jsonb), '{reason}', '"lines_differ"') FROM "inbound_document" d WHERE f."inbound_document_id" = d."id" AND d."status" <> 1 AND f."status" = 'open' AND f."kind" IN ('possible_duplicate', 'amount_mismatch', 'number_conflict') AND f."detail_json" ->> 'reason' IS NULL;
