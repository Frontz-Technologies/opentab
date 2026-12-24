-- Greek VAT rates in force now, as the Greek provider lists them (packages/country-gr vat.json).
-- A test compares both. Each row names a source for its rate and a start date from the law; the zero row is category E,
-- never Z: Z forbids an exemption reason (BR-Z-10) and Greek 0 % is an exemption.
-- The zero row starts on 2000-11-07, the day Law 2859/2000 (the VAT Code) took
-- effect; its source URL is the myDATA document that names the category.
-- Intra-EU supply is K, export G, outside the scope O; none of them is E.
INSERT INTO "tax_rate" ("country_code", "tax_type", "category_code", "rate", "valid_from", "source_url", "reviewed_on", "label_key") VALUES
  ('GR', 'vat', 'S', 24, '2016-06-01', 'https://www.e-nomothesia.gr/kat-oikonomia/nomos-4389-2016-phek-94a-27-5-2016.html', '2026-12-24', 'tax.vat.standard'),
  ('GR', 'vat', 'S', 13, '2011-01-01', 'https://www.taxheaven.gr/circulars/11755/pol-1003-3-1-2011', '2026-12-24', 'tax.vat.reduced'),
  ('GR', 'vat', 'S', 6, '2015-07-20', 'https://www.lawspot.gr/nomothesia/n-4334-2015/arthro-1-nomos-4334-2015-forologika-metra/', '2026-12-24', 'tax.vat.super_reduced'),
  ('GR', 'vat', 'E', 0, '2000-11-07', 'https://www.aade.gr/sites/default/files/2024-10/ENG_myDATA%20API%20Documentation%20v1.0.9_official_erp.pdf', '2026-12-24', 'tax.vat.exempt');
