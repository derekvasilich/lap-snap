-- Launch fee schedule (8% + $0.99, see core/fees.ts DEFAULT_FEE_SCHEDULE) and Canadian tax rates
-- on digital goods (core/tax.ts CANADA_TAX_RATES). Provincial sales taxes stay unverified, so
-- they aren't charged until an accountant confirms them.
INSERT INTO "fee_schedules" ("version", "region", "pct_bps", "fixed_cents", "min_fee_cents", "currency", "effective_from")
VALUES (1, 'default', 800, 99, 0, 'CAD', '2026-01-01')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "tax_rates" ("country", "region", "type", "rate_ppm", "verified", "effective_from")
VALUES
  ('CA', 'ON', 'hst', 130000, true, '2025-04-01'),
  ('CA', 'NB', 'hst', 150000, true, '2025-04-01'),
  ('CA', 'NL', 'hst', 150000, true, '2025-04-01'),
  ('CA', 'NS', 'hst', 140000, true, '2025-04-01'),
  ('CA', 'PE', 'hst', 150000, true, '2025-04-01'),
  ('CA', 'AB', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'NT', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'NU', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'YT', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'BC', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'BC', 'pst', 70000, false, '2025-04-01'),
  ('CA', 'SK', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'SK', 'pst', 60000, false, '2025-04-01'),
  ('CA', 'MB', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'MB', 'rst', 70000, false, '2025-04-01'),
  ('CA', 'QC', 'gst', 50000, true, '2025-04-01'),
  ('CA', 'QC', 'qst', 99750, false, '2025-04-01')
ON CONFLICT DO NOTHING;
