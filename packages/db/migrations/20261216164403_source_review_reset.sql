-- myDATA rows that no document uses yet are deleted: the next sync reads them
-- again with the current rules (the stored review reason, the self-assessed
-- and booked VAT, the source total). Linked and ignored rows stay; a re-read
-- refreshes their source columns. Flags go with their rows (ON DELETE
-- CASCADE) and attachments only lose the link (ON DELETE SET NULL).
DELETE FROM "inbound_document"
WHERE "source" IN ('mydata_received', 'mydata_transmitted')
  AND "status" = 1
  AND "matched_expense_id" IS NULL
  AND "matched_invoice_id" IS NULL
  AND "matched_credit_note_id" IS NULL;
--> statement-breakpoint
-- Rewind both cursors, of every organisation, so the next normal Sync reads
-- every record again (each step is idempotent). The row stays: without it the
-- sync falls back to its default start date and skips older records.
-- startDate, environment and accountKey are kept.
UPDATE "connector_sync_state"
SET "cursor_json" = jsonb_set(
      jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(
              jsonb_set(
                jsonb_set("cursor_json", '{baselineMark}', '"0"'),
                '{maxMarkSeen}', '"0"'),
              '{continuation}', 'null'::jsonb),
            '{attempts}', '{}'::jsonb),
          '{replayFrom}', 'null'::jsonb),
        '{partial}', 'false'::jsonb),
      '{rev}', to_jsonb(COALESCE(("cursor_json"->>'rev')::int, 0) + 1)),
    "updated_at" = now()
WHERE "connector" IN ('mydata:transmitted', 'mydata:received')
  AND "cursor_json" IS NOT NULL
  AND jsonb_typeof("cursor_json") = 'object';
