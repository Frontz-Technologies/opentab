ALTER TABLE "inbound_document" ADD COLUMN "source_uid" varchar(100);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "withheld_amount" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "inbound_document" ADD COLUMN "bare_number" varchar(100);--> statement-breakpoint
-- Added without NOT NULL: the backfill below sets it for every row first.
ALTER TABLE "inbound_document" ADD COLUMN "direction" varchar(10);--> statement-breakpoint
-- One pass over the table. myDATA rows read the stored payload; every other
-- row (mail) is a purchase. A transmitted purchase (a type with a purchase VAT
-- rule: 13.x, 14.1-14.4, 14.30, 14.31, 16.1; 14.5 is a sale) names its issuer
-- as the counterparty, like the mapper does for new rows. The control
-- character clean-up, cut and tax ID normalisation mirror the mapper and
-- `normalizeTaxId`; the own-country prefix is the organisation's. The trim is
-- JavaScript's (all Unicode whitespace, not only ASCII), as in the mapper.
-- The cuts count code points, the mapper counts UTF-16 units: they differ only
-- for astral characters near a limit.
UPDATE "inbound_document" AS d SET
  "source_uid" = nullif(left(t."c_uid", 100), ''),
  "bare_number" = CASE
    WHEN d."source" = 'mailbox' THEN d."document_number"
    ELSE nullif(left(t."c_aa", 100), '')
  END,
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
    THEN nullif(left(t."c_name", 255), '')
    ELSE d."counterparty_name"
  END,
  "counterparty_tax_id" = CASE
    WHEN t."is_purchase"
    THEN nullif(
      regexp_replace(
        regexp_replace(upper(left(t."c_vat", 50)), '[^A-Z0-9]', '', 'g'),
        CASE
          WHEN t."org_country" IS NULL OR t."org_country" !~ '^[A-Z]{2}$' THEN '^'
          WHEN t."org_country" IN ('GR', 'EL') THEN '^(EL|GR)(?=[0-9])'
          ELSE '^' || t."org_country" || '(?=[0-9])'
        END,
        ''
      ),
      ''
    )
    ELSE d."counterparty_tax_id"
  END
FROM (
  SELECT i."id", upper(btrim(o."country_code")) AS "org_country", coalesce(
    i."source" = 'mydata_transmitted'
    AND i."raw_payload_json"->'invoiceHeader'->>'invoiceType' IN ('13.1', '13.2', '13.3', '13.4', '13.30', '13.31', '14.1', '14.2', '14.3', '14.4', '14.30', '14.31', '16.1'),
    false
  ) AS "is_purchase",
  regexp_replace(regexp_replace(i."raw_payload_json"->>'uid', '[\x01-\x1f\x7f]+', ' ', 'g'), '^[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$', '', 'g') AS "c_uid",
  regexp_replace(regexp_replace(i."raw_payload_json"->'invoiceHeader'->>'aa', '[\x01-\x1f\x7f]+', ' ', 'g'), '^[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$', '', 'g') AS "c_aa",
  regexp_replace(regexp_replace(i."raw_payload_json"->'issuer'->>'name', '[\x01-\x1f\x7f]+', ' ', 'g'), '^[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$', '', 'g') AS "c_name",
  regexp_replace(regexp_replace(i."raw_payload_json"->'issuer'->>'vatNumber', '[\x01-\x1f\x7f]+', ' ', 'g'), '^[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\s\u00a0\ufeff\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$', '', 'g') AS "c_vat"
  FROM "inbound_document" i
  JOIN "organisation" o ON o."id" = i."org_id"
) AS t
WHERE d."id" = t."id";--> statement-breakpoint
ALTER TABLE "inbound_document" ALTER COLUMN "direction" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "inbound_document" ADD CONSTRAINT "inbound_document_direction_check" CHECK ("inbound_document"."direction" IN ('purchase', 'sale'));
