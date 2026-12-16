-- An expense made for an inbound record was keyed "doc:<record id>", or by the
-- myDATA builder's sha256 of "<org>\nmydata\n<source>\n<MARK>". The new key is
-- "src:<source>:<hash>", the hash being the first 32 hex characters of the
-- sha256 of the tax office's UID, else of the reference (MARK or mail id): the
-- same document under a new MARK shares it, so it is never booked twice. Only
-- the oldest expense per new key keeps a key; a later copy loses it (the unique
-- index allows one per organisation and key). Keys of typed, CSV and recurring
-- expenses match neither old shape and stay.
WITH "keys" AS (
  SELECT
    e."id", e."org_id", e."created_at",
    'src:' || i."source" || ':' || substr(encode(sha256(convert_to(coalesce(nullif(i."source_uid", ''), nullif(i."external_ref", ''), ''), 'UTF8')), 'hex'), 1, 32) AS "new_key"
  FROM "expense" e
  JOIN "inbound_document" i
    ON i."org_id" = e."org_id"
   AND (
     e."import_idempotency_key" = 'doc:' || i."id"::text
     OR (i."external_ref" IS NOT NULL AND e."import_idempotency_key" = encode(sha256(convert_to(i."org_id"::text || E'\nmydata\n' || i."source" || E'\n' || coalesce(i."external_ref", ''), 'UTF8')), 'hex'))
   )
), "ranked" AS (
  SELECT "id", "new_key",
    row_number() OVER (PARTITION BY "org_id", "new_key" ORDER BY "created_at", "id") AS "n"
  FROM "keys"
)
UPDATE "expense" SET "import_idempotency_key" = CASE WHEN "ranked"."n" = 1 THEN "ranked"."new_key" END
FROM "ranked" WHERE "expense"."id" = "ranked"."id";
--> statement-breakpoint
UPDATE "expense" SET "import_idempotency_key" = NULL
WHERE "import_idempotency_key" LIKE 'doc:%'
  AND NOT EXISTS (
    SELECT 1 FROM "inbound_document" i
    WHERE i."org_id" = "expense"."org_id" AND 'doc:' || i."id"::text = "expense"."import_idempotency_key"
  );
