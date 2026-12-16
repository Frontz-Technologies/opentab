-- Reverse-charge purchases that an older sync stopped (flagged, never booked)
-- are deleted: the next sync reads them again, one expense of the cost lines.
-- Linked and ignored rows stay. Flags go with their rows (ON DELETE CASCADE).
DELETE FROM "inbound_document"
WHERE "source" = 'mydata_transmitted'
  AND "status" = 1
  AND "matched_expense_id" IS NULL
  AND "matched_invoice_id" IS NULL
  AND "matched_credit_note_id" IS NULL
  AND "raw_payload_json"->'invoiceHeader'->>'invoiceType' IN ('14.1', '14.2', '14.3', '14.4', '14.31');
--> statement-breakpoint
-- The total as printed on the record, for the rows stored before the column
-- existed. Text that is not a plain amount is skipped, never cast.
UPDATE "inbound_document"
SET "source_gross_amount" = ("raw_payload_json"->'invoiceSummary'->>'totalGrossValue')::numeric
WHERE "source" IN ('mydata_received', 'mydata_transmitted')
  AND "source_gross_amount" IS NULL
  AND "raw_payload_json"->'invoiceSummary'->>'totalGrossValue' ~ '^-?[0-9]{1,10}(\.[0-9]{1,2})?$';
--> statement-breakpoint
-- Rewind the transmitted cursor so the next normal Sync reads every record
-- again (each step is idempotent). The row stays: without it the sync falls
-- back to its default start date and skips older records. startDate,
-- environment and accountKey are kept.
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
WHERE "connector" = 'mydata:transmitted'
  AND "cursor_json" IS NOT NULL
  AND jsonb_typeof("cursor_json") = 'object';
