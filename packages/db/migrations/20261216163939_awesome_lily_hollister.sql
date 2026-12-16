ALTER TABLE "inbound_document" ADD COLUMN "source_uid" varchar(100);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "withheld_amount" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "bare_number" varchar(100);--> statement-breakpoint
-- Added without NOT NULL: the backfill below sets it for every row first.
ALTER TABLE "inbound_document" ADD COLUMN "direction" varchar(10);--> statement-breakpoint
-- One pass over the table. myDATA rows read the stored payload; every other
-- row (mail) is a purchase. A transmitted purchase (13.x, 14.x, 16.1) names its
-- issuer as the counterparty, like the mapper does for new rows. The control
-- character clean-up, cut and tax ID normalisation mirror the mapper and
-- `normalizeTaxId`.
UPDATE "inbound_document" AS d SET
  "source_uid" = nullif(left(btrim(regexp_replace(d."raw_payload_json"->>'uid', '[\x01-\x1f\x7f]+', ' ', 'g')), 100), ''),
  "bare_number" = nullif(left(btrim(regexp_replace(d."raw_payload_json"->'invoiceHeader'->>'aa', '[\x01-\x1f\x7f]+', ' ', 'g')), 100), ''),
  "withheld_amount" = CASE
    WHEN d."raw_payload_json"->'invoiceSummary'->>'totalWithheldAmount' ~ '^[0-9]{1,10}(\.[0-9]+)?$'
    THEN (d."raw_payload_json"->'invoiceSummary'->>'totalWithheldAmount')::numeric(12, 2)
  END,
  "direction" = CASE
    WHEN d."source" = 'mydata_transmitted' AND NOT t."is_purchase" THEN 'sale'
    ELSE 'purchase'
  END,
  "counterparty_name" = CASE
    WHEN t."is_purchase"
    THEN nullif(left(btrim(regexp_replace(d."raw_payload_json"->'issuer'->>'name', '[\x01-\x1f\x7f]+', ' ', 'g')), 255), '')
    ELSE d."counterparty_name"
  END,
  "counterparty_tax_id" = CASE
    WHEN t."is_purchase"
    THEN nullif(
      regexp_replace(
        regexp_replace(upper(left(btrim(regexp_replace(d."raw_payload_json"->'issuer'->>'vatNumber', '[\x01-\x1f\x7f]+', ' ', 'g')), 50)), '[^A-Z0-9]', '', 'g'),
        CASE WHEN d."country_code" IN ('GR', 'EL') THEN '^(EL|GR)(?=[0-9])' ELSE '^' || d."country_code" || '(?=[0-9])' END,
        ''
      ),
      ''
    )
    ELSE d."counterparty_tax_id"
  END
FROM (
  SELECT "id", coalesce(
    "source" = 'mydata_transmitted'
    AND "raw_payload_json"->'invoiceHeader'->>'invoiceType' IN ('13.1', '13.2', '13.3', '13.4', '13.30', '13.31', '14.1', '14.2', '14.3', '14.4', '14.30', '14.31', '16.1'),
    false
  ) AS "is_purchase"
  FROM "inbound_document"
) AS t
WHERE d."id" = t."id";--> statement-breakpoint
ALTER TABLE "inbound_document" ALTER COLUMN "direction" SET DEFAULT 'purchase';--> statement-breakpoint
ALTER TABLE "inbound_document" ALTER COLUMN "direction" SET NOT NULL;
